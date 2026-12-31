# PAC App native desktop

For a personal ACO server, start with the [SSH desktop client](../../README.md#build-pac-app-on-your-computer). That client opens a workspace over a local tunnel. The code in this directory is the native Electron host for the PAC product, including window management, preloads, the local helper and account-based connections. It shares the [renderer](../web/) and [client packages](../packages/). Account features require access to the corresponding services.

## Build from source

Use a dedicated development account or VM on a graphical computer. Install Git, Node.js 26.x (at least 26.5.0), npm and pnpm 12.26.0. Use Python 3, Make and a C/C++ toolchain for native dependencies. For Linux desktop development, install `pkg-config` and the `libsecret-1` headers. The optional Apple Speech helper uses Swift and the macOS SDK.

From the repository root, run these steps in order.

```sh
pnpm install --frozen-lockfile
pnpm --dir aco/server run build:bundle
pnpm build:native
```

The server entry is `aco/server/dist/bin.mjs`. The host, workers and preloads go to `clients/native/dist-electron/`. Use a separate checkout when an existing ACO deployment is running. Rebuilding the server can replace its output directory.

For native device integration, install the Go version required by [go.mod](../../shared/pac-node/go.mod) or newer. In Bash, build the helper for the current machine.

```bash
make -C shared/pac-node build
```

On macOS the helper is `shared/pac-node/dist/darwin-<architecture>/Pac`. On Linux the native Make target writes `shared/pac-node/dist/pac-node`. Set `PAC_NODE_PATH` to its absolute path in the host terminal. The SSH desktop client does not need this helper.

## Run a development session

Use two Bash terminals in the **same checkout**, each at the repository root. The development renderer binds to loopback. Keep it open.

```bash
PAC_PRODUCT=1 VITE_PAC_PRODUCT=1 VITE_PAC_COMMUNITY=0 VITE_PAC_WEB=0 \
T3CODE_DEV_WEB_HOST=127.0.0.1 PORT=5733 pnpm --dir clients/web exec vp dev
```

In the other terminal, verify that this is your renderer on port 5733. Use a new test profile. The launcher obtains the pinned Electron runtime on first use.

```bash
profile="$(mktemp -d)" || exit 1
if [ "$(uname -s)" = Linux ]; then
  export PAC_NODE_PATH="$PWD/shared/pac-node/dist/pac-node"
fi
T3CODE_HOME="$profile/state" T3CODE_DESKTOP_USER_DATA_DIR="$profile/user-data" \
T3CODE_DISABLE_AUTO_UPDATE=true VITE_DEV_SERVER_URL=http://127.0.0.1:5733 \
PAC_PRODUCT=1 pnpm --dir clients/native start
```

Keep the profile private. Close the test window, stop the renderer and review the profile for files you want to keep before removing it. Do not point the development host at a remote or untrusted renderer.

## Code and assets

| Area | Entry point |
| --- | --- |
| Window lifecycle, shell and preloads | [Native host](src/) and [build configuration](vite.config.ts) |
| PAC-specific desktop services | [PAC integration](src/pac/) |
| Device helper | [Go sources](../../shared/pac-node/) |
| Platform helpers | [Swift, C and Rust sources](../../t3/native/) |
| Terminal | [Ghostty adapter](../../t3/packages/terminal-ghostty/src/) and [WASM build script](../web/scripts/build-libghostty-wasm.sh) |
| Artwork | [PAC desktop icons](../../t3/assets/pac/) |

The development build does not sign or notarize an installer. Optional vendor SDKs, service credentials and release signing keys are separate from this checkout. For the server, pairing and upgrades, follow the [self-hosting guide](../../docs/self-hosting.md).
