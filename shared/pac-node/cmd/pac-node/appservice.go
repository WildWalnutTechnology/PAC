package main

// pac-node app-service：把 PAC App 自带的节点装成开机即在线的系统服务（方案 4.1「开机即在线」）。
// App 在用户打开开关时提权调用：
//
//	pac-node app-service install --program <节点程序> --user <本机用户> --home <家目录> --log <日志文件> -- up …
//	pac-node app-service uninstall
//	pac-node app-service status      → {"ok":true,"installed":bool,"running":bool,…}（普通权限）
//
// 服务永远以 --user 的身份运行，不以 root 或 SYSTEM 运行 App 状态目录里（用户可写）的程序：
//   - macOS：LaunchDaemon com.personalagentcomputer.pac.device（UserName/GroupName 是这个用户），开机即起，
//     退出后 3 秒重启。和独立安装的 com.personalagentcomputer.pac-node.device 是两个不同的服务。
//     跑的是 `<程序> app-service run --log <日志> -- up …`：日志由节点进程自己打开（见 appServicePlist）。
//   - Windows：没有用户的密码就不能以这个用户的身份装成开机即起的服务，所以退一步：计划任务 PacAppNode，
//     在这个用户登录时以他的身份启动（不提权），失败后每分钟重试。status 里 mode 是 "logon"，note 写明。
//   - Linux：不支持（App 自己拉起节点）。
//
// --program 之后、-- 之后的参数原样保存在 plist / 任务里；第一个必须是 up。install 重复执行时就地换成新的
// 程序和参数并重启。

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

const (
	appServiceLabel = "com.personalagentcomputer.pac.device"
	// appServiceOwner 是 PAC App 的 bundle ID：macOS 的「登录项」据此把这个后台服务显示在 PAC 名下，
	// 而不是单独显示一个 pac-node。
	appServiceOwner       = "com.personalagentcomputer.pac"
	appServiceTask        = "PacAppNode"
	appServiceMaxLogBytes = 10 << 20
)

// appServiceSpec 是 install 的参数。
type appServiceSpec struct {
	Program string
	User    string
	Home    string
	Log     string
	Args    []string
	// Group 是用户的主组（macOS 的 GroupName）。
	Group string
}

// appServiceState 是 status 的应答。
type appServiceState struct {
	OK           bool   `json:"ok"`
	Installed    bool   `json:"installed"`
	Running      bool   `json:"running"`
	Supported    bool   `json:"supported"`
	Mode         string `json:"mode,omitempty"`
	Name         string `json:"name,omitempty"`
	Note         string `json:"note,omitempty"`
	Legacy       bool   `json:"legacy,omitempty"`
	LegacyOwned  bool   `json:"legacyOwned,omitempty"`
	CurrentOwned bool   `json:"currentOwned,omitempty"`
	// JobState 是服务管理器里这个服务的状态（launchd 的 state、Windows 计划任务的 State）。
	JobState string `json:"jobState,omitempty"`
	// LastExitCode 是 launchd 报告的上次退出码（若为 78 等，说明服务进程未能起来）。
	LastExitCode *int `json:"lastExitCode,omitempty"`
	// ProgramMissing / StaleProgram 说明已装的服务指向的程序文件不在了或来自旧的 App 副本。
	ProgramMissing bool `json:"programMissing,omitempty"`
	StaleProgram   bool `json:"staleProgram,omitempty"`
	// ProcessRunning 是服务管理器里的进程是否活着；Running 还要求节点已经真正入网。
	ProcessRunning bool `json:"processRunning,omitempty"`
	// RuntimeState / ServiceError 来自由服务进程自己写的运行状态文件。
	RuntimeState string `json:"runtimeState,omitempty"`
	ServiceError string `json:"serviceError,omitempty"`
}

// nodeStartError 标记 cmdUp 在入网阶段失败：系统服务可以在进程内退避重试，不必退出让 launchd 反复拉起。
type nodeStartError struct{ err error }

func (e *nodeStartError) Error() string { return e.err.Error() }
func (e *nodeStartError) Unwrap() error { return e.err }

// appServiceRuntime 是服务进程写的健康状态；进程活着但节点一直入不了网时，status 据此报告未就绪和原因。
type appServiceRuntime struct {
	State string `json:"state"`
	PID   int    `json:"pid,omitempty"`
	Error string `json:"error,omitempty"`
}

func appServiceRuntimePath(logPath string) string {
	if logPath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(logPath), "app-service-state.json")
}

func writeAppServiceRuntime(path string, rt appServiceRuntime) {
	if path == "" {
		return
	}
	if rt.PID == 0 {
		rt.PID = os.Getpid()
	}
	data, err := json.Marshal(rt)
	if err != nil {
		return
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".pac-app-service-state-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(append(data, '\n')); err == nil {
		err = f.Chmod(0o600)
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		_ = os.Rename(f.Name(), path)
	}
}

func readAppServiceRuntime(path string) *appServiceRuntime {
	if path == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var rt appServiceRuntime
	if json.Unmarshal(data, &rt) != nil || rt.State == "" {
		return nil
	}
	return &rt
}

// applyAppServiceRuntime 把服务进程报告的健康状态并进 status。旧版本装的 plist/任务不写状态文件，
// 这时仍然按服务管理器是否在跑判定，保持升级前的行为。
func applyAppServiceRuntime(st *appServiceState, processRunning bool, logPath string) {
	st.ProcessRunning = processRunning
	if !processRunning {
		st.Running = false
		return
	}
	path := appServiceRuntimePath(logPath)
	if path == "" {
		st.Running = processRunning
		return
	}
	if _, err := os.Stat(path); err != nil {
		st.Running = processRunning
		return
	}
	rt := readAppServiceRuntime(path)
	if rt == nil {
		st.Running = processRunning
		return
	}
	st.RuntimeState = rt.State
	st.ServiceError = rt.Error
	switch rt.State {
	case "running":
		st.Running = true
	default:
		st.Running = false
	}
}

type appServiceError struct{ Code, Msg string }

func (e *appServiceError) Error() string { return e.Msg }

func appServiceFail(code, format string, args ...any) error {
	return &appServiceError{Code: code, Msg: fmt.Sprintf(format, args...)}
}

const appServiceUsage = "usage: app-service install --program PATH --user NAME --home DIR --log FILE -- up … | uninstall [--user NAME] | status"

// parseAppServiceInstall 解析并核对 install 的参数。lookup 找本机用户（测试里换掉）。
func parseAppServiceInstall(args []string, lookup func(string) (*user.User, error)) (appServiceSpec, error) {
	var spec appServiceSpec
	fs := flag.NewFlagSet("app-service install", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&spec.Program, "program", "", "节点程序（绝对路径）")
	fs.StringVar(&spec.User, "user", "", "以哪个本机用户的身份运行")
	fs.StringVar(&spec.Home, "home", "", "这个用户的家目录")
	fs.StringVar(&spec.Log, "log", "", "日志文件")
	if err := fs.Parse(args); err != nil {
		return spec, appServiceFail("usage", "%s", appServiceUsage)
	}
	// flag 在 -- 处停下，剩下的就是 App 自己跑的 up 参数。
	dashed := false
	for _, a := range args {
		if a == "--" {
			dashed = true
			break
		}
	}
	spec.Args = fs.Args()
	if !dashed || len(spec.Args) == 0 || spec.Args[0] != "up" {
		return spec, appServiceFail("usage", "the node command after -- must start with up; %s", appServiceUsage)
	}
	for _, a := range spec.Args {
		if strings.ContainsRune(a, 0) || strings.ContainsAny(a, "\r\n") {
			return spec, appServiceFail("bad_args", "an argument contains a control character")
		}
	}
	if !filepath.IsAbs(spec.Program) {
		return spec, appServiceFail("bad_program", "--program must be an absolute path")
	}
	st, err := os.Stat(spec.Program)
	if err != nil || !st.Mode().IsRegular() {
		return spec, appServiceFail("bad_program", "--program %s is not a file", spec.Program)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm()&0o111 == 0 {
		return spec, appServiceFail("bad_program", "--program %s is not executable", spec.Program)
	}
	if spec.User == "" {
		return spec, appServiceFail("bad_user", "--user is required")
	}
	u, err := lookup(spec.User)
	if err != nil {
		return spec, appServiceFail("bad_user", "no local user %q", spec.User)
	}
	if runtime.GOOS != "windows" && u.Uid == "0" {
		// 绝不以 root 运行用户可写路径上的程序。
		return spec, appServiceFail("bad_user", "the service must not run as root")
	}
	if g, gerr := user.LookupGroupId(u.Gid); gerr == nil {
		spec.Group = g.Name
	}
	if !filepath.IsAbs(spec.Home) {
		return spec, appServiceFail("bad_home", "--home must be an absolute path")
	}
	if st, err := os.Stat(spec.Home); err != nil || !st.IsDir() {
		return spec, appServiceFail("bad_home", "--home %s is not a directory", spec.Home)
	}
	if !filepath.IsAbs(spec.Log) {
		return spec, appServiceFail("bad_log", "--log must be an absolute path")
	}
	if st, err := os.Stat(filepath.Dir(spec.Log)); err != nil || !st.IsDir() {
		return spec, appServiceFail("bad_log", "the directory of --log %s does not exist", spec.Log)
	}
	return spec, nil
}

func cmdAppService(ctx context.Context, args []string) int {
	return appService(ctx, args, os.Stdout)
}

func appService(ctx context.Context, args []string, out io.Writer) int {
	enc := json.NewEncoder(out)
	fail := func(err error) int {
		code := "failed"
		var ae *appServiceError
		if errors.As(err, &ae) {
			code = ae.Code
		}
		enc.Encode(map[string]any{"ok": false, "code": code, "error": err.Error()})
		return 1
	}
	if len(args) == 0 {
		return fail(appServiceFail("usage", "%s", appServiceUsage))
	}
	switch args[0] {
	case "install":
		spec, err := parseAppServiceInstall(args[1:], user.Lookup)
		if err != nil {
			return fail(err)
		}
		if err := appServiceInstall(spec); err != nil {
			return fail(err)
		}
		enc.Encode(appServiceStatus())
		return 0
	case "uninstall":
		var owner string
		if runtime.GOOS == "darwin" && len(args) == 3 && args[1] == "--user" && args[2] != "" {
			owner = args[2]
		} else if len(args) != 1 {
			return fail(appServiceFail("usage", "%s", appServiceUsage))
		}
		if err := appServiceUninstall(owner); err != nil {
			return fail(err)
		}
		enc.Encode(appServiceStatus())
		return 0
	case "status":
		enc.Encode(appServiceStatus())
		return 0
	case "run":
		// 服务（macOS 的 LaunchDaemon、Windows 的计划任务）跑的就是这一条：日志写进 --log，然后跑 up。
		return appServiceRun(ctx, args[1:])
	}
	return fail(appServiceFail("usage", "%s", appServiceUsage))
}

// appServiceRun 是 `app-service run --log FILE -- up …`：日志由这个进程（以服务的用户身份）自己打开，
// 计划任务本来也不能重定向输出。up 结束（出错，或者程序文件被换掉了要让位）时以非零退出，launchd 和计划任务据此重启。
func appServiceRun(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("app-service run", flag.ContinueOnError)
	logPath := fs.String("log", "", "日志文件")
	if err := fs.Parse(args); err != nil || fs.NArg() == 0 || fs.Arg(0) != "up" {
		fmt.Fprintln(os.Stderr, appServiceUsage)
		return 2
	}
	if *logPath != "" {
		if f, err := openAppServiceLog(*logPath, appServiceMaxLogBytes); err == nil {
			defer f.Close()
			log.SetOutput(f)
			os.Stdout, os.Stderr = f, f
			_ = redirectStderr(f)
		}
	}
	runtimePath := appServiceRuntimePath(*logPath)
	setRuntime := func(state, errText string) {
		writeAppServiceRuntime(runtimePath, appServiceRuntime{State: state, Error: errText})
	}
	setRuntime("starting", "")
	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	attempts := 0
	delay := time.Second
	// 入网失败只重试有限次数，最终退出让服务管理器重启进程，这样自动更新的 GuardStart
	// 能记到启动失败，必要时换回上一个版本。另一个节点暂时占着状态目录（errNodeBusy）
	// 不算版本故障：隔几秒再试，等 App 的兜底节点让出锁。
	const maxStartAttempts = 5
	for {
		err := cmdUp(ctx, fs.Args()[1:], runtime.GOOS == "darwin", func() {
			attempts = 0
			setRuntime("running", "")
		})
		if err == nil {
			return 1
		}
		if ctx.Err() != nil {
			log.Printf("app-service: %v", err)
			if runtimePath != "" {
				_ = os.Remove(runtimePath)
			}
			return 1
		}
		if selfProgram != "" {
			if now, statErr := os.Stat(selfProgram); programAtLaunch == nil || statErr != nil || !sameFileState(programAtLaunch, now) {
				log.Printf("app-service: the program file changed while starting; exiting so the service manager runs the new copy")
				return 1
			}
		}
		var startErr *nodeStartError
		busy := errors.Is(err, errNodeBusy)
		if !errors.As(err, &startErr) && !busy {
			log.Printf("app-service: %v", err)
			setRuntime("failed", err.Error())
			return 1
		}
		if busy {
			setRuntime("starting", err.Error())
			log.Printf("app-service: %v; waiting for the other device node to stop", err)
			delay = 5 * time.Second
		} else {
			attempts++
			setRuntime("failed", err.Error())
			if attempts >= maxStartAttempts {
				log.Printf("app-service: %v; giving up after %d attempts so the service manager can restart it", err, attempts)
				return 1
			}
			log.Printf("app-service: %v; retrying in %s", err, delay)
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			if runtimePath != "" {
				_ = os.Remove(runtimePath)
			}
			return 1
		case <-timer.C:
		}
		if !busy {
			delay = min(2*delay, 30*time.Second)
		}
	}
}

// openAppServiceLog 打开 app-service 的日志文件；超过上限时先轮转改名为 path.1 再开新文件。
func openAppServiceLog(path string, maxBytes int64) (*os.File, error) {
	if maxBytes > 0 {
		if fi, err := os.Stat(path); err == nil && fi.Size() > maxBytes {
			_ = os.Rename(path, path+".1")
		}
	}
	return os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
}

func xmlText(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;").Replace(s)
}

// appServicePlist 是 macOS 的 LaunchDaemon：以 spec.User 的身份跑 spec.Program spec.Args…。
func appServicePlist(spec appServiceSpec) string {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>` + appServiceLabel + `</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>` + appServiceOwner + `</string>
  </array>
  <key>UserName</key>
  <string>` + xmlText(spec.User) + "</string>\n")
	if spec.Group != "" {
		b.WriteString("  <key>GroupName</key>\n  <string>" + xmlText(spec.Group) + "</string>\n")
	}
	b.WriteString("  <key>InitGroups</key>\n  <true/>\n  <key>ProgramArguments</key>\n  <array>\n")
	// 日志由节点自己（已经是这个用户）打开，不交给 launchd：--log 在用户可写的目录里，不让任何以 root
	// 身份进行的写落到用户能换成符号链接的路径上。
	for _, a := range append([]string{spec.Program, "app-service", "run", "--log", spec.Log, "--"}, spec.Args...) {
		b.WriteString("    <string>" + xmlText(a) + "</string>\n")
	}
	// ProcessType 不能用 Background 或 Adaptive：远程命令是节点的子进程，会继承后台优先级，CPU 慢数倍。
	b.WriteString(`  </array>
  <key>WorkingDirectory</key>
  <string>` + xmlText(spec.Home) + `</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>` + xmlText(spec.Home) + `</string>
    <key>USER</key>
    <string>` + xmlText(spec.User) + `</string>
    <key>LOGNAME</key>
    <string>` + xmlText(spec.User) + `</string>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>3</integer>
  <key>ProcessType</key>
  <string>Standard</string>
</dict>
</plist>
`)
	return b.String()
}

// windowsArg 按 Windows 命令行的规则给一个参数加引号（照抄 syscall.EscapeArg，那个只在 Windows 上编译）。
func windowsArg(s string) string {
	if s == "" {
		return `""`
	}
	if !strings.ContainsAny(s, "\"\\ \t") {
		return s
	}
	hasSpace := strings.ContainsAny(s, " \t")
	var b []byte
	if hasSpace {
		b = append(b, '"')
	}
	slashes := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch c {
		case '\\':
			slashes++
		case '"':
			for ; slashes > 0; slashes-- {
				b = append(b, '\\')
			}
			b = append(b, '\\')
		default:
			slashes = 0
		}
		b = append(b, c)
	}
	if hasSpace {
		for ; slashes > 0; slashes-- {
			b = append(b, '\\')
		}
		b = append(b, '"')
	}
	return string(b)
}

// windowsSplitArgs 按 CommandLineToArgvW 的规则拆开 windowsArg 拼出的命令行参数。
func windowsSplitArgs(line string) []string {
	var args []string
	var b strings.Builder
	started := false
	inQuote := false
	for i := 0; i < len(line); i++ {
		c := line[i]
		if c == ' ' || c == '\t' {
			if inQuote {
				b.WriteByte(c)
			} else if started {
				args = append(args, b.String())
				b.Reset()
				started = false
			}
			continue
		}
		started = true
		if c == '\\' {
			n := 0
			for i+n < len(line) && line[i+n] == '\\' {
				n++
			}
			if i+n < len(line) && line[i+n] == '"' {
				b.WriteString(strings.Repeat("\\", n/2))
				if n%2 == 1 {
					b.WriteByte('"')
				} else if inQuote {
					inQuote = false
				} else {
					inQuote = true
				}
				i += n
				continue
			}
			b.WriteString(strings.Repeat("\\", n))
			i += n - 1
			continue
		}
		if c == '"' {
			inQuote = !inQuote
			continue
		}
		b.WriteByte(c)
	}
	if started {
		args = append(args, b.String())
	}
	return args
}

// appServiceRuntimeLog 从计划任务的命令行参数里找出 --log 指向的日志文件。
func appServiceRuntimeLog(arguments string) string {
	args := windowsSplitArgs(arguments)
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--log" {
			return args[i+1]
		}
	}
	return ""
}

// appServiceTaskArgs 是计划任务的参数：app-service run --log … -- up …。
func appServiceTaskArgs(spec appServiceSpec) string {
	parts := []string{"app-service", "run", "--log", windowsArg(spec.Log), "--"}
	for _, a := range spec.Args {
		parts = append(parts, windowsArg(a))
	}
	return strings.Join(parts, " ")
}

// appServiceTaskXML 是 Windows 的计划任务：spec.User 登录时以他的身份（不提权）启动，失败每分钟重试。
func appServiceTaskXML(spec appServiceSpec) string {
	u := xmlText(spec.User)
	return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>PAC device service for ` + u + `</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>` + u + `</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>` + u + `</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>` + xmlText(spec.Program) + `</Command>
      <Arguments>` + xmlText(appServiceTaskArgs(spec)) + `</Arguments>
      <WorkingDirectory>` + xmlText(spec.Home) + `</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`
}
