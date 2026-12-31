package channel

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/caps"
)

// 心跳里的设备负载：CPU、显存、是否有人在用。都是尽力而为，取不到时为零。

var cpuState struct {
	sync.Mutex
	idle, total uint64
}

func cpuPercent() float64 {
	switch runtime.GOOS {
	case "linux":
		b, err := os.ReadFile("/proc/stat")
		if err != nil {
			return 0
		}
		line, _, _ := strings.Cut(string(b), "\n")
		f := strings.Fields(line)
		if len(f) < 5 || f[0] != "cpu" {
			return 0
		}
		var total, idle uint64
		for i, s := range f[1:] {
			v, _ := strconv.ParseUint(s, 10, 64)
			total += v
			if i == 3 || i == 4 { // idle + iowait
				idle += v
			}
		}
		cpuState.Lock()
		defer cpuState.Unlock()
		dt, di := total-cpuState.total, idle-cpuState.idle
		first := cpuState.total == 0
		cpuState.total, cpuState.idle = total, idle
		if first || dt == 0 {
			return 0
		}
		return 100 * float64(dt-di) / float64(dt)
	case "darwin":
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "ps", "-A", "-o", "%cpu=").Output()
		if err != nil {
			return 0
		}
		var sum float64
		for _, l := range strings.Fields(string(out)) {
			v, _ := strconv.ParseFloat(strings.Replace(l, ",", ".", 1), 64)
			sum += v
		}
		p := sum / float64(runtime.NumCPU())
		if p > 100 {
			p = 100
		}
		return p
	}
	return 0
}

var hidIdleRe = regexp.MustCompile(`"HIDIdleTime"\s*=\s*(\d+)`)

// userActive：macOS 上看键鼠空闲时间，两分钟内有操作算有人在用。
func userActive() bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ioreg", "-c", "IOHIDSystem", "-d", "4").Output()
	if err != nil {
		return false
	}
	m := hidIdleRe.FindSubmatch(out)
	if m == nil {
		return false
	}
	ns, _ := strconv.ParseUint(string(bytes.TrimSpace(m[1])), 10, 64)
	return time.Duration(ns) < 2*time.Minute
}

func gpuMemUsed(ctx context.Context) uint64 {
	if _, err := exec.LookPath("nvidia-smi"); err != nil {
		return 0
	}
	gpus, err := caps.NvidiaGPUs(ctx)
	if err != nil {
		return 0
	}
	var mb float64
	for _, g := range gpus {
		mb += g.MemoryUsedMB
	}
	return uint64(mb * 1024 * 1024)
}
