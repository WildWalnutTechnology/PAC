//go:build windows

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

// Windows 支持两种安装模式：
//  1. 默认（无需管理员权限）：登录时由 HKCU\...\Run 拉起无窗口守护进程，循环看护真正的节点进程。
//  2. --system（需管理员权限）：安装为真正的 Windows 服务（PacNode，StartAutomatic + SCM 故障自动重启），
//     开机无需登录桌面即可启动，内部同样看护节点子进程以支持在线二进制替换升级（pac-node update）。
const (
	winServiceName  = "PacNode"
	runKey          = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
	runValue        = "PacNode"
	stageEnv        = "PAC_NODE_STAGE"
	detachedProcess = 0x00000008
	newProcessGroup = 0x00000200
	noWindow        = 0x08000000
	restartInterval = 3 * time.Second
)

func checkServicePrereq(cfg serviceConfig) error {
	if !cfg.System {
		return nil
	}
	m, err := mgr.Connect()
	if err != nil {
		return errors.New("系统级安装需要管理员权限：请以管理员身份打开 PowerShell 再运行")
	}
	_ = m.Disconnect()
	return nil
}

func checkUninstallPrereq(_ string, acct *nodeAccount) error {
	if acct != nil && acct.ServiceMode == "system" {
		m, err := mgr.Connect()
		if err != nil {
			return errors.New("这台设备安装的是 Windows 系统服务，卸载需要管理员权限：请以管理员身份打开 PowerShell 再运行")
		}
		_ = m.Disconnect()
	}
	return nil
}

func spawnSupervisor(dir string) error {
	cmd := exec.Command(nodeProgram(dir), "run", "--service", "--dir", dir)
	cmd.Env = append(os.Environ(), stageEnv+"=supervisor")
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: detachedProcess | newProcessGroup, HideWindow: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func stopAndDeleteWinService(m *mgr.Mgr) {
	s, err := m.OpenService(winServiceName)
	if err != nil {
		return
	}
	defer s.Close()
	if st, qerr := s.Query(); qerr == nil && st.State != svc.Stopped {
		_, _ = s.Control(svc.Stop)
		deadline := time.Now().Add(15 * time.Second)
		for time.Now().Before(deadline) {
			if st, qerr = s.Query(); qerr != nil || st.State == svc.Stopped {
				break
			}
			time.Sleep(300 * time.Millisecond)
		}
	}
	_ = s.Delete()
}

func installWindowsService(dir string) error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("connect service manager: %w", err)
	}
	defer m.Disconnect()
	stopAndDeleteWinService(m)
	s, err := m.CreateService(
		winServiceName,
		nodeProgram(dir),
		mgr.Config{
			StartType:   mgr.StartAutomatic,
			DisplayName: "PAC Device Node",
			Description: "Connects this computer to your PAC account network.",
		},
		"run", "--service", "--windows-service", "--dir", dir,
	)
	if err != nil {
		return fmt.Errorf("create service: %w", err)
	}
	defer s.Close()
	_ = s.SetRecoveryActions([]mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 3 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 5 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 10 * time.Second},
	}, 60)
	_ = s.SetRecoveryActionsOnNonCrashFailures(true)
	if err := s.Start(); err != nil {
		return fmt.Errorf("start service: %w", err)
	}
	return nil
}

func installService(dir string, cfg serviceConfig) (string, error) {
	if cfg.System {
		if err := installWindowsService(dir); err != nil {
			return "", err
		}
		return "已安装为 Windows 系统服务（PacNode）：开机无需登录桌面即可自动上线。", nil
	}
	command := fmt.Sprintf(`"%s" run --service --dir "%s"`, nodeProgram(dir), dir)
	if out, err := exec.Command("reg.exe", "add", runKey, "/v", runValue, "/t", "REG_SZ", "/d", command, "/f").CombinedOutput(); err != nil {
		return "", fmt.Errorf("reg add: %v %s", err, strings.TrimSpace(string(out)))
	}
	if err := spawnSupervisor(dir); err != nil {
		return "", err
	}
	return "pac-node 会在你登录 Windows 时自动启动（如需重启免登录自启，请以管理员运行并加 --system）。", nil
}

// removeService 可能由节点自己调用（设备被账户移除）：先删启动项或系统服务，结束守护进程。
func removeService(dir string, _ serviceConfig) {
	_ = exec.Command("reg.exe", "delete", runKey, "/v", runValue, "/f").Run()
	if m, err := mgr.Connect(); err == nil {
		stopAndDeleteWinService(m)
		_ = m.Disconnect()
	}
	pidFile := filepath.Join(dir, "supervisor.pid")
	b, err := os.ReadFile(pidFile)
	if err != nil {
		return
	}
	os.Remove(pidFile)
	if pid, _ := strconv.Atoi(strings.TrimSpace(string(b))); pid > 0 && pid != os.Getpid() {
		_ = exec.Command("taskkill.exe", "/PID", strconv.Itoa(pid), "/T", "/F").Run()
	}
}

type pacWinService struct {
	dir string
}

func (ws *pacWinService) Execute(_ []string, r <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	const accepts = svc.AcceptStop | svc.AcceptShutdown
	changes <- svc.Status{State: svc.StartPending}
	stopCh := make(chan struct{})
	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		runChildLoop(ws.dir, stopCh)
	}()
	changes <- svc.Status{State: svc.Running, Accepts: accepts}
	for {
		select {
		case <-doneCh:
			changes <- svc.Status{State: svc.Stopped}
			return false, 0
		case req := <-r:
			switch req.Cmd {
			case svc.Interrogate:
				changes <- req.CurrentStatus
			case svc.Stop, svc.Shutdown:
				changes <- svc.Status{State: svc.StopPending}
				close(stopCh)
				<-doneCh
				changes <- svc.Status{State: svc.Stopped}
				return false, 0
			}
		}
	}
}

func runChildLoop(dir string, stopCh <-chan struct{}) {
	for {
		select {
		case <-stopCh:
			return
		default:
		}
		if _, err := os.Stat(filepath.Join(dir, "account.json")); errors.Is(err, os.ErrNotExist) {
			if m, merr := mgr.Connect(); merr == nil {
				if s, serr := m.OpenService(winServiceName); serr == nil {
					_ = s.Delete()
					_ = s.Close()
				}
				_ = m.Disconnect()
			}
			return
		}
		logFile, err := runLogFile(dir)
		if err != nil {
			return
		}
		cmd := exec.Command(nodeProgram(dir), "run", "--service", "--dir", dir)
		cmd.Env = append(os.Environ(), stageEnv+"=child")
		cmd.Stdout, cmd.Stderr = logFile, logFile
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: noWindow, HideWindow: true}
		if err := cmd.Start(); err == nil {
			waitDone := make(chan struct{})
			go func() {
				_ = cmd.Wait()
				close(waitDone)
			}()
			select {
			case <-waitDone:
			case <-stopCh:
				if cmd.Process != nil {
					_ = exec.Command("taskkill.exe", "/PID", strconv.Itoa(cmd.Process.Pid), "/T", "/F").Run()
				}
				<-waitDone
				_ = logFile.Close()
				return
			}
		}
		_ = logFile.Close()
		select {
		case <-stopCh:
			return
		case <-time.After(restartInterval):
		}
	}
}

// superviseRun 分两种：Windows 服务由 SCM 驱动子进程看护循环；普通启动项换成无窗口守护进程循环跑节点。
func superviseRun(ctx context.Context, dir string, winService bool) (bool, error) {
	if os.Getenv(stageEnv) == "child" {
		return false, nil
	}
	if isSvc, _ := svc.IsWindowsService(); winService || isSvc {
		return true, svc.Run(winServiceName, &pacWinService{dir: dir})
	}
	if os.Getenv(stageEnv) != "supervisor" {
		return true, spawnSupervisor(dir)
	}
	pidFile := filepath.Join(dir, "supervisor.pid")
	if b, err := os.ReadFile(pidFile); err == nil {
		// 已经有一个守护进程在跑（重复登录、重复安装）：不再起第二个。
		if pid, _ := strconv.Atoi(strings.TrimSpace(string(b))); pid > 0 && pid != os.Getpid() {
			if out, _ := exec.Command("tasklist.exe", "/FI", "PID eq "+strconv.Itoa(pid), "/NH").Output(); strings.Contains(strings.ToLower(string(out)), "pac-node") {
				return true, nil
			}
		}
	}
	_ = os.WriteFile(pidFile, []byte(strconv.Itoa(os.Getpid())+"\n"), 0o600)
	stopCh := make(chan struct{})
	go func() {
		<-ctx.Done()
		close(stopCh)
	}()
	runChildLoop(dir, stopCh)
	return true, nil
}
