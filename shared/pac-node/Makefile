# pac-node 的构建脚本。
# make gen    从 ../pac-proto 生成 gen/pacnodev1（需要 protoc、protoc-gen-go、protoc-gen-go-grpc）
# make test   跑全部测试
# make dist   构建 Linux 无界面安装的 amd64、arm64 程序。
# make cross  额外检查 macOS 和 Windows 的编译。
MODULE  := github.com/wuzihuang/pac/pac-node
VERSION ?= 0.1.0-$(shell git rev-parse --short HEAD 2>/dev/null || echo dev)
LDFLAGS := -s -w -X $(MODULE)/internal/version.Version=$(VERSION)
export GOTOOLCHAIN ?= local
MACOSX_DEPLOYMENT_TARGET ?= 12.0
CGO_CFLAGS ?= -O2 -g
CGO_LDFLAGS ?= -O2 -g
# Clang otherwise targets the build Mac's SDK. Include the minimum in cgo flags
# as well so Go never reuses objects built for a different deployment target.
DARWIN_MIN_FLAG := -mmacosx-version-min=$(MACOSX_DEPLOYMENT_TARGET)
DARWIN_ENV := MACOSX_DEPLOYMENT_TARGET="$(MACOSX_DEPLOYMENT_TARGET)" CGO_CFLAGS="$(CGO_CFLAGS) $(DARWIN_MIN_FLAG)" CGO_LDFLAGS="$(CGO_LDFLAGS) $(DARWIN_MIN_FLAG)"
NATIVE_OUTPUT := dist/pac-node
ifeq ($(shell go env GOOS),darwin)
NATIVE_ENV := $(DARWIN_ENV)
NATIVE_OUTPUT := dist/darwin-$(shell go env GOARCH)/Pac
NATIVE_FLAGS := -X $(MODULE)/internal/version.CommandName=Pac
endif

.PHONY: gen test vet build dist release cross tools

tools:
	go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11
	go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.0

gen:
	protoc -I ../pac-proto \
		--go_out=. --go_opt=module=$(MODULE) \
		--go-grpc_out=. --go-grpc_opt=module=$(MODULE) \
		pac/node/v1/channel.proto

test:
	go test ./...

vet:
	go vet ./...

build:
	$(NATIVE_ENV) go build -ldflags "$(LDFLAGS) $(NATIVE_FLAGS)" -o $(NATIVE_OUTPUT) ./cmd/pac-node

dist:
	GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -ldflags "$(LDFLAGS)" -o dist/pac-node-linux-amd64 ./cmd/pac-node
	GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -ldflags "$(LDFLAGS)" -o dist/pac-node-linux-arm64 ./cmd/pac-node

# make release VERSION=0.2.0 将 Linux 独立安装包、校验值和签名清单放在 dist/release/node-$(VERSION)/。
# deploy/install.sh 从控制面的 /runtime/node-$(VERSION)/ 下载程序并校验。
# 发布时将该目录上传到 R2，并更新 platform/control-plane/wrangler.jsonc 的 PAC_NODE_VERSION。
# RELEASE_KEY 是发布密钥的私钥文件；对应公钥在 internal/update.ReleaseKeys。
RELEASE_DIR := dist/release/node-$(VERSION)
RELEASE_KEY ?= $(HOME)/.pac-release/node-release-ed25519.key
release:
	rm -rf $(RELEASE_DIR) && mkdir -p $(RELEASE_DIR)
	GOOS=linux   GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o $(RELEASE_DIR)/pac-node-linux-amd64 ./cmd/pac-node
	GOOS=linux   GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o $(RELEASE_DIR)/pac-node-linux-arm64 ./cmd/pac-node
	cd $(RELEASE_DIR) && shasum -a 256 pac-node-* > SHA256SUMS
	go run ./cmd/pac-node-release manifest --version $(VERSION) --dir $(RELEASE_DIR) --key $(RELEASE_KEY)

cross: dist
	GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -o /dev/null ./cmd/pac-node
	GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o /dev/null ./cmd/pac-node
