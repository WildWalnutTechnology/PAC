# Build from the repo root (the SDK comes in through a named build context):
#   docker build --build-context sdk=aco/app-sdk --build-context pac-mindmap=aco/apps/mindmap -t localhost/pac-community/board:dev aco/apps/board

# 依赖里 SDK 是 file:../../app-sdk，所以构建上下文摆成
# /repo/aco/{app-sdk, apps/board} 让 file: 路径能解到。
FROM node:22-alpine AS deps
WORKDIR /repo/aco/apps/board
COPY --from=sdk package.json /repo/aco/app-sdk/package.json
COPY --from=pac-mindmap package.json /repo/aco/apps/mindmap/package.json
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=pac-npm,target=/root/.npm/_cacache npm ci --prefer-offline --no-audit --no-fund

FROM deps AS production-deps
RUN npm prune --omit=dev --no-audit --no-fund

FROM deps AS build
COPY --from=sdk src /repo/aco/app-sdk/src
COPY --from=pac-mindmap . /repo/aco/apps/mindmap
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
COPY vendor ./vendor
ARG GOMAXPROCS
ARG RAYON_NUM_THREADS
RUN --mount=type=cache,id=pac-board-build,target=/repo/aco/apps/board/node_modules/.cache,sharing=locked \
    NODE_COMPILE_CACHE=/repo/aco/apps/board/node_modules/.cache/node npm run build

FROM node:22-alpine
# Noto CJK：服务端 SVG → PNG 导出时中文才能渲染出来
RUN apk add --no-cache font-noto-cjk
ENV NODE_ENV=production PORT=8080 PAC_LISTEN_HOST=0.0.0.0 PAC_DATA_DIR=/data
WORKDIR /app
COPY --from=production-deps /repo/aco/apps/board/node_modules ./node_modules
RUN rm -f node_modules/@t3tools/pac-app-sdk
COPY --from=sdk package.json /app/node_modules/@t3tools/pac-app-sdk/package.json
COPY --from=sdk src /app/node_modules/@t3tools/pac-app-sdk/src
RUN rm -f node_modules/@t3tools/pac-mindmap
COPY --from=pac-mindmap package.json attributes.js i18n.js outline.js tree.js relations.js edits.js geometry.js routeLinks.js art.js merge.js serialize.js xmind-output.js /app/node_modules/@t3tools/pac-mindmap/
COPY src/shared ./src/shared
COPY src/server ./src/server
COPY --chmod=0644 pac-app.json ./pac-app.json
RUN mkdir -p /data && chown node:node /data
COPY --from=build /repo/aco/apps/board/dist ./dist
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "src/server/server.js"]
