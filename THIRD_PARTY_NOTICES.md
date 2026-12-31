# Third-party licenses and notices

PAC is an unofficial derivative of [T3 Code](https://github.com/pingdotgg/t3code). PAC is independent of T3 Tools, Inc. T3 Tools, Inc. does not sponsor, endorse, or maintain this project.

The terms in the root [LICENSE](LICENSE) apply to PAC’s original contributions. Third-party code and assets remain under their respective licenses, including any commercial use those licenses allow. The original copyright and permission notices are part of this distribution. Names and trademarks belong to their respective owners.

## Source and bundled components

| Component | Attribution and license |
| --- | --- |
| T3 Code | The web client, server, shared packages and build tooling incorporate and modify upstream code. Copyright (c) 2026 T3 Tools Inc. [MIT license](t3/LICENSE) · [Trademark policy](t3/TRADEMARK.md) |
| Drawnix | PAC Board and Docs incorporate modified Drawnix components. Copyright (c) 2024 Drawnix. [Board MIT](aco/apps/board/vendor/LICENSE) · [Docs MIT](aco/apps/docs/vendor/LICENSE) |
| opencode Office viewers | Copyright (c) 2025 opencode. [MIT license](clients/web/src/components/files/office/LICENSE.opencode) |
| Pierre Words | The [vendored package](clients/web/deps/) contains its Apache 2.0 license in `package/LICENSE.md` and its source revision in `package/t3-fork.json`. See the [upstream fork and changes](clients/web/deps/README.md). |
| Ghostty terminal engine | Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors. [MIT license](t3/native/libghostty-vt/LICENSE) |
| Symbols Nerd Font Mono | Copyright (c) 2014 Ryan L McIntyre. [MIT license](t3/packages/terminal-ghostty/src/fonts/LICENSE) |
| Montserrat and Departure Mono | Copyright 2011 The Montserrat Project Authors and copyright 2022–2024 Helena Zhang, respectively. [SIL Open Font License 1.1](clients/web/src/pac/fonts/OFL.txt) |
| Lobe Icons | Copyright (c) 2023 LobeHub. [MIT license](clients/web/src/pac/model-logos/LobeIcons-LICENSE.txt) |
| Simple Icons | [Connector vectors](clients/web/src/pac/settings/connectorGlyphs.ts) and [extension vectors](clients/web/src/pac/settings/extensionGlyphs.ts) include [Simple Icons](https://github.com/simple-icons/simple-icons) under [CC0 1.0](t3/third-party-licenses/spdx/v3.28.0/CC0-1.0.json). Additional attributions appear in the source. |
| Morphing icons | Copyright (c) 2025 REICON. [MIT notice in source](clients/web/src/pac/PacMorphIcon.tsx) |
| Ocean rendering | Copyright (c) 2014 David Li. [MIT notice in source](clients/web/src/pac/desktop/ocean.ts) |
| Bloub flat outlines | Copyright (c) 2026 Jérémy Perret and MeowSora. The [outline data](clients/packages/pac-mascot/src/portrait/spiritArt.json) includes the MIT license. |

## Desktop host, agent services and apps

| Component | Attribution and license |
| --- | --- |
| [OpenMausBot](https://github.com/milind-soni/OpenMausBot/tree/7e949472abb5b3d55549423665845e325070de2a) | The optional BOT build pins v0.1.213. It adapts the UI, model drivers and storage integration and omits the separately licensed enterprise bundle. [Apache 2.0](https://github.com/milind-soni/OpenMausBot/blob/7e949472abb5b3d55549423665845e325070de2a/LICENSE) · [NOTICE](https://github.com/milind-soni/OpenMausBot/blob/7e949472abb5b3d55549423665845e325070de2a/NOTICE) · [Build and notices](aco/release/openmausbot/stage.sh) |
| Agent HUD | [Upstream, pinned source and modifications](clients/native/pac-hud/vendor/NOTICE.md) · [Apache 2.0](clients/native/pac-hud/vendor/LICENSE) |
| Letter Glitch | Copyright © 2026 David Haz. [MIT with Commons Clause](clients/web/src/pac/onboarding/letter-glitch/LICENSE.md) |
| Lucide and Feather | Copyright © Lucide Contributors and Cole Bemis. [ISC and MIT notices](aco/apps/native-window/LICENSE.lucide) |
| [Everything](https://www.voidtools.com/) | Copyright © 2018 David Carpenter. [License](aco/apps/everything/LICENSE.Everything). The Dockerfile fetches the upstream distribution at build time. |
| [VideoLAN VLC](https://www.videolan.org/vlc/) | The [VLC Dockerfile](aco/apps/vlc/Dockerfile) installs Debian packages. Their own licenses and corresponding source obligations apply when distributing an image. |

The [desktop lockfile](clients/desktop/package-lock.json), [OpenMausBot server lockfile](aco/release/openmausbot/package-lock.json), [Go module](shared/pac-node/go.mod) and individual [app directories](aco/apps/) identify additional dependencies. External model CLIs, accounts and managed services retain their own terms. Credit for integrations also goes to [EverOS](https://github.com/EverMind-AI/EverOS), [OpenTV](https://github.com/nexu-io/opentv), [OpenDesign](https://github.com/nexu-io/open-design) and [Paper Shaders](https://github.com/paper-design/shaders).

## Additional attributions

The [notice inventory](t3/third-party-licenses.config.json) records the source URLs, authors and terms used by the upstream build tools. The inventory includes other platforms. Only the components used by a particular build apply to that build. The [license text directory](t3/third-party-licenses/spdx/v3.28.0/) and [ONNX Runtime notices](t3/third-party-licenses/onnxruntime-node-1.31.1.txt) accompany it.

The following projects carry the [MIT license](t3/LICENSE) with the respective copyright holders listed here.

- GitHub gemoji alias data — Copyright (c) 2019 GitHub, Inc.
- Ionic keyboard assist — Copyright (c) 2015-present Drifty Co.
- agent-device — Copyright (c) 2026 Callstack
- expo-device-hub — Copyright (c) 2015-present 650 Industries, Inc. (aka Expo)
- micromark-extension-llm-math — Copyright (c) 2020 Titus Wormer

The device integration also draws on serve-sim, originally created by Evan Bacon, copyright 2026 Evan Bacon, under the [Apache License 2.0](t3/third-party-licenses/spdx/v3.28.0/Apache-2.0.json). It includes material from the WebRTC project, copyright (c) 2011, The WebRTC project authors. All rights reserved. [BSD 3-Clause terms](t3/third-party-licenses/spdx/v3.28.0/BSD-3-Clause.json) apply to that material.

KaTeX mathematical fonts are distributed under the [SIL Open Font License 1.1](t3/third-party-licenses/spdx/v3.28.0/OFL-1.1.json). Copyright (c) 2009–2010 Design Science, Inc. and copyright (c) 2014–2018 Khan Academy.

The four interface sounds are derived from the following [CC0 1.0](t3/third-party-licenses/spdx/v3.28.0/CC0-1.0.json) recordings.

- [Notification Sound 1](https://freesound.org/people/deadrobotmusic/sounds/750607/) and [Notification Sound 3](https://freesound.org/people/deadrobotmusic/sounds/750609/) by deadrobotmusic
- [Folder_Whoosh.wav](https://freesound.org/people/BaggoNotes/sounds/704258/) by BaggoNotes
- [Contarex camera shutter.wav](https://freesound.org/people/Tonik1105/sounds/520684/) by Tonik1105

## Dependencies and redistribution

The [lockfile](pnpm-lock.yaml) identifies the dependencies installed by the package manager. Their licenses and notices accompany the individual packages. Some third-party SDKs, external services and separately installed tools have additional terms. Before redistributing a compiled build, include the notices for all dependencies and assets used by that build.
