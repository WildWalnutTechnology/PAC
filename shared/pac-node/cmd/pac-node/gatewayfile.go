package main

// 装了 App 的设备经隐私网关让云电脑进来：名单由 App 写进 --gateway-file，节点自己连。
//
// App 从账户取回开了隐私网关的云电脑（含跳板凭据），连同这台设备的 ID 写进这个文件（0600）；
// 关掉「允许云电脑控制」或「隐私网关」时写空名单。节点每五秒重读一次，跟名单对齐。
// 通道密钥 gateway_ed25519_key 放在文件旁边，节点启动时没有就生成，公钥写在 .pub 里，
// App 把公钥交给账户，账户里任意一台登录着的 App 再把它写进云电脑的 authorized_keys。
//
// 这样通道不靠哪个 App 开着：App 关了、换了一个 App 用同一个节点，云电脑照样进得来，
// 跟私网直连的云电脑一样，只由开关管。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/sshd"
)

// gatewayFile 是 --gateway-file 的内容。
type gatewayFile struct {
	DeviceID string          `json:"deviceId"`
	Gateways []gatewayTarget `json:"gateways"`
}

// prepareGatewayFile 生成通道密钥（已有就不动），返回管通道的 gatewayLinks。
func prepareGatewayFile(path string, srv gatewayServer) (*gatewayLinks, error) {
	dir := filepath.Dir(path)
	if _, _, err := sshd.LoadOrCreateHostKey(filepath.Join(dir, "gateway_ed25519_key")); err != nil {
		return nil, err
	}
	return newGatewayLinks(dir, "", srv), nil
}

// watchGatewayFile 每五秒重读名单；读不懂的文件保持上一次的名单，删掉的文件等于空名单。
func watchGatewayFile(ctx context.Context, path string, links *gatewayLinks) {
	var last []byte
	first := true
	for {
		b, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			b, err = []byte("{}"), nil
		}
		if err == nil && (first || !bytes.Equal(b, last)) {
			var f gatewayFile
			if perr := json.Unmarshal(b, &f); perr != nil {
				log.Printf("gateway: %s: %v", path, perr)
			} else {
				links.SetFor(ctx, f.DeviceID, f.Gateways)
			}
			last, first = b, false
		}
		select {
		case <-ctx.Done():
			links.Set(context.Background(), nil)
			return
		case <-time.After(5 * time.Second):
		}
	}
}
