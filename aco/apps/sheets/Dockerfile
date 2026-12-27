# Build from the repo root (the SDK comes in through a named build context):
#   docker build --build-context sdk=aco/app-sdk -t localhost/pac-community/sheets:dev aco/apps/sheets

# 依赖里 SDK 是 file:../../app-sdk，所以构建上下文摆成
# /repo/aco/{app-sdk, apps/sheets} 让 file: 路径能解到。
FROM node:22-alpine AS deps
WORKDIR /repo/aco/apps/sheets
COPY --from=sdk package.json /repo/aco/app-sdk/package.json
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=pac-npm,target=/root/.npm/_cacache npm ci --prefer-offline --no-audit --no-fund

FROM deps AS production-deps
RUN npm prune --omit=dev --no-audit --no-fund

FROM deps AS build
COPY --from=sdk src /repo/aco/app-sdk/src
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
ARG GOMAXPROCS
ARG RAYON_NUM_THREADS
RUN --mount=type=cache,id=pac-sheets-build,target=/repo/aco/apps/sheets/node_modules/.cache,sharing=locked \
    NODE_COMPILE_CACHE=/repo/aco/apps/sheets/node_modules/.cache/node npm run build

FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 PAC_LISTEN_HOST=0.0.0.0 PAC_DATA_DIR=/data
WORKDIR /app
COPY --from=production-deps /repo/aco/apps/sheets/node_modules ./node_modules
RUN rm -f node_modules/@t3tools/pac-app-sdk
COPY --from=sdk package.json /app/node_modules/@t3tools/pac-app-sdk/package.json
COPY --from=sdk src /app/node_modules/@t3tools/pac-app-sdk/src
COPY package.json pac-app.json ./
COPY src/shared ./src/shared
COPY src/server ./src/server
RUN mkdir -p /data && chown node:node /data
COPY --from=build /repo/aco/apps/sheets/dist ./dist
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "src/server/server.js"]
