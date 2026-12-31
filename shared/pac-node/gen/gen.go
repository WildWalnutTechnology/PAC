// Package gen 放从 pac-proto 生成的代码。改了 .proto 之后在 pac-node 目录运行 `go generate ./gen` 或 `make gen`。
package gen

//go:generate protoc -I ../../pac-proto --go_out=.. --go_opt=module=github.com/wuzihuang/pac/pac-node --go-grpc_out=.. --go-grpc_opt=module=github.com/wuzihuang/pac/pac-node pac/node/v1/channel.proto
