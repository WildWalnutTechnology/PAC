// Package version 记录 pac-node 的版本和设备通道协议版本。
package version

// Version 在构建时用 -ldflags "-X .../internal/version.Version=..." 覆盖。
var Version = "0.1.0-dev"

// CommandName 仅用于本机帮助和诊断。Mac 的 PAC App 构建时改为 Pac。
var CommandName = "pac-node"

// Protocol 是设备通道的协议版本（Hello.protocol）。改 pac-proto 时加一。
const Protocol = 2

// MinCloudProtocol 是这个 pac-node 还能对接的最老的运行时协议。
const MinCloudProtocol = 1
