package caps

import (
	"context"
	"encoding/json"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/version"
)

func init() {
	register(Handler{Name: "system.info", Run: systemInfo})
	register(Handler{Name: "gpu.status", Supported: gpuSupported, Run: gpuStatus})
}

// SystemInfo 是 system.info 的结果。
type SystemInfo struct {
	OS          string `json:"os"`
	Arch        string `json:"arch"`
	Hostname    string `json:"hostname"`
	CPUs        int    `json:"cpus"`
	MemoryBytes uint64 `json:"memory_bytes"`
	OSVersion   string `json:"os_version,omitempty"`
	NodeVersion string `json:"pac_node_version"`
}

func systemInfo(ctx context.Context, c *Call) (*Outcome, error) {
	h, _ := os.Hostname()
	return &Outcome{Result: SystemInfo{
		OS:          runtime.GOOS,
		Arch:        runtime.GOARCH,
		Hostname:    h,
		CPUs:        runtime.NumCPU(),
		MemoryBytes: totalMemory(),
		OSVersion:   osVersion(ctx),
		NodeVersion: version.Version,
	}}, nil
}

func osVersion(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	switch runtime.GOOS {
	case "darwin":
		if out, _, err := run(ctx, nil, "sw_vers", "-productVersion"); err == nil {
			return "macOS " + strings.TrimSpace(string(out))
		}
	case "linux":
		if b, err := os.ReadFile("/etc/os-release"); err == nil {
			for _, l := range strings.Split(string(b), "\n") {
				if v, ok := strings.CutPrefix(l, "PRETTY_NAME="); ok {
					return strings.Trim(v, `"`)
				}
			}
		}
	}
	return ""
}

// GPU 是一块显卡。
type GPU struct {
	Index          int     `json:"index"`
	Name           string  `json:"name"`
	Vendor         string  `json:"vendor,omitempty"`
	Cores          string  `json:"cores,omitempty"`
	MemoryTotalMB  float64 `json:"memory_total_mb,omitempty"`
	MemoryUsedMB   float64 `json:"memory_used_mb,omitempty"`
	UtilizationPct float64 `json:"utilization_pct,omitempty"`
}

// gpuSupported：macOS 总有（system_profiler + ioreg）；其他系统要能找到显卡（nvidia-smi、rocm-smi 或 lspci 里有显卡）。
// 不需要 root，不用 powermetrics。
var gpuProbe = sync.OnceValue(func() bool {
	if runtime.GOOS == "darwin" || has("nvidia-smi") || has("rocm-smi") {
		return true
	}
	if runtime.GOOS == "linux" {
		gpus, _ := linuxPCIGPUs(context.Background())
		return len(gpus) > 0
	}
	return false
})

func gpuSupported() bool { return gpuProbe() }

func gpuStatus(ctx context.Context, c *Call) (*Outcome, error) {
	if has("nvidia-smi") {
		gpus, err := NvidiaGPUs(ctx)
		if err != nil {
			return nil, Errf("gpu_query_failed", "nvidia-smi: %v", err)
		}
		return &Outcome{Result: map[string]any{"source": "nvidia-smi", "gpus": gpus}}, nil
	}
	if runtime.GOOS == "darwin" {
		gpus, err := appleGPUs(ctx)
		if err != nil {
			return nil, Errf("gpu_query_failed", "system_profiler: %v", err)
		}
		source := "system_profiler"
		if util, used, ok := appleGPUUsage(ctx); ok && len(gpus) > 0 {
			gpus[0].UtilizationPct, gpus[0].MemoryUsedMB = util, used
			source += "+ioreg"
		}
		return &Outcome{Result: map[string]any{"source": source, "gpus": gpus}}, nil
	}
	if has("rocm-smi") {
		if gpus, err := rocmGPUs(ctx); err == nil && len(gpus) > 0 {
			return &Outcome{Result: map[string]any{"source": "rocm-smi", "gpus": gpus}}, nil
		}
	}
	if runtime.GOOS == "linux" {
		if gpus, err := linuxPCIGPUs(ctx); err == nil && len(gpus) > 0 {
			return &Outcome{Result: map[string]any{"source": "lspci", "gpus": gpus}}, nil
		}
	}
	return &Outcome{Result: map[string]any{"source": "none", "gpus": []GPU{}}}, nil
}

var ioregUtil = regexp.MustCompile(`"Device Utilization %"\s*=\s*(\d+)`)
var ioregMem = regexp.MustCompile(`"In use system memory"\s*=\s*(\d+)`)

// appleGPUUsage 从 ioreg 的 IOAccelerator 读 Apple 显卡的占用和已用内存（不需要 root）。
func appleGPUUsage(ctx context.Context) (util, usedMB float64, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, _, err := run(ctx, nil, "ioreg", "-r", "-d", "1", "-w", "0", "-c", "IOAccelerator")
	if err != nil {
		return 0, 0, false
	}
	return ParseIoregGPU(string(out))
}

// ParseIoregGPU 解析 ioreg 输出里的 PerformanceStatistics。
func ParseIoregGPU(s string) (util, usedMB float64, ok bool) {
	m := ioregUtil.FindStringSubmatch(s)
	if m == nil {
		return 0, 0, false
	}
	util, _ = strconv.ParseFloat(m[1], 64)
	if mm := ioregMem.FindStringSubmatch(s); mm != nil {
		b, _ := strconv.ParseFloat(mm[1], 64)
		usedMB = b / (1 << 20)
	}
	return util, usedMB, true
}

// rocmGPUs 用 rocm-smi 查 AMD 显卡。
func rocmGPUs(ctx context.Context) ([]GPU, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, _, err := run(ctx, nil, "rocm-smi", "--showproductname", "--showuse", "--showmeminfo", "vram", "--json")
	if err != nil {
		return nil, err
	}
	return ParseRocm(out)
}

// ParseRocm 解析 rocm-smi --json 的输出。
func ParseRocm(out []byte) ([]GPU, error) {
	var doc map[string]map[string]string
	if err := json.Unmarshal(out, &doc); err != nil {
		return nil, err
	}
	var gpus []GPU
	for card, f := range doc {
		idx, err := strconv.Atoi(strings.TrimPrefix(card, "card"))
		if err != nil {
			continue
		}
		g := GPU{Index: idx, Vendor: "AMD", Name: f["Card series"]}
		if g.Name == "" {
			g.Name = f["Card model"]
		}
		g.UtilizationPct, _ = strconv.ParseFloat(f["GPU use (%)"], 64)
		if v, err := strconv.ParseFloat(f["VRAM Total Memory (B)"], 64); err == nil {
			g.MemoryTotalMB = v / (1 << 20)
		}
		if v, err := strconv.ParseFloat(f["VRAM Total Used Memory (B)"], 64); err == nil {
			g.MemoryUsedMB = v / (1 << 20)
		}
		gpus = append(gpus, g)
	}
	sort.Slice(gpus, func(i, j int) bool { return gpus[i].Index < gpus[j].Index })
	return gpus, nil
}

// linuxPCIGPUs 在没有厂商工具时用 lspci 列出显卡（只有型号）。
func linuxPCIGPUs(ctx context.Context) ([]GPU, error) {
	if !has("lspci") {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, _, err := run(ctx, nil, "lspci", "-mm")
	if err != nil {
		return nil, err
	}
	return ParseLspci(string(out)), nil
}

// ParseLspci 从 `lspci -mm` 里挑出显卡（VGA、3D、Display 类）。虚拟机的模拟显卡（QEMU、VMware、Cirrus 等）不算。
func ParseLspci(s string) []GPU {
	var gpus []GPU
	for _, l := range strings.Split(s, "\n") {
		f := splitQuoted(l)
		if len(f) < 4 {
			continue
		}
		class := f[1]
		if !strings.Contains(class, "VGA") && !strings.Contains(class, "3D") && !strings.Contains(class, "Display") {
			continue
		}
		vendor := f[2]
		lv := strings.ToLower(vendor + " " + f[3])
		if strings.Contains(lv, "qemu") || strings.Contains(lv, "vmware") || strings.Contains(lv, "cirrus") || strings.Contains(lv, "bochs") || strings.Contains(lv, "red hat") || strings.Contains(lv, "aspeed") || strings.Contains(lv, "matrox") {
			continue
		}
		gpus = append(gpus, GPU{Index: len(gpus), Name: f[3], Vendor: vendor})
	}
	return gpus
}

// splitQuoted 切开 lspci -mm 的一行：第一个字段是槽位，其余字段带引号。
func splitQuoted(l string) []string {
	var out []string
	l = strings.TrimSpace(l)
	if l == "" {
		return nil
	}
	sp := strings.IndexByte(l, ' ')
	if sp < 0 {
		return nil
	}
	out = append(out, l[:sp])
	rest := l[sp:]
	for {
		i := strings.IndexByte(rest, '"')
		if i < 0 {
			break
		}
		j := strings.IndexByte(rest[i+1:], '"')
		if j < 0 {
			break
		}
		out = append(out, rest[i+1:i+1+j])
		rest = rest[i+j+2:]
	}
	return out
}

// NvidiaGPUs 用 nvidia-smi 查询显卡。
func NvidiaGPUs(ctx context.Context) ([]GPU, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, _, err := run(ctx, nil, "nvidia-smi", "--query-gpu=index,name,memory.total,memory.used,utilization.gpu", "--format=csv,noheader,nounits")
	if err != nil {
		return nil, err
	}
	var gpus []GPU
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.Split(line, ",")
		if len(f) < 5 {
			continue
		}
		for i := range f {
			f[i] = strings.TrimSpace(f[i])
		}
		idx, _ := strconv.Atoi(f[0])
		tot, _ := strconv.ParseFloat(f[2], 64)
		used, _ := strconv.ParseFloat(f[3], 64)
		util, _ := strconv.ParseFloat(f[4], 64)
		gpus = append(gpus, GPU{Index: idx, Name: f[1], Vendor: "NVIDIA", MemoryTotalMB: tot, MemoryUsedMB: used, UtilizationPct: util})
	}
	return gpus, nil
}

func appleGPUs(ctx context.Context) ([]GPU, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, _, err := run(ctx, nil, "system_profiler", "SPDisplaysDataType", "-json")
	if err != nil {
		return nil, err
	}
	var doc struct {
		Items []map[string]any `json:"SPDisplaysDataType"`
	}
	if err := json.Unmarshal(out, &doc); err != nil {
		return nil, err
	}
	str := func(m map[string]any, k string) string {
		if v, ok := m[k].(string); ok {
			return v
		}
		return ""
	}
	gpus := []GPU{}
	for i, it := range doc.Items {
		g := GPU{Index: i, Name: str(it, "sppci_model"), Vendor: str(it, "spdisplays_vendor"), Cores: str(it, "sppci_cores")}
		if g.Name == "" {
			g.Name = str(it, "_name")
		}
		g.Vendor = strings.TrimPrefix(g.Vendor, "sppci_vendor_")
		gpus = append(gpus, g)
	}
	return gpus, nil
}
