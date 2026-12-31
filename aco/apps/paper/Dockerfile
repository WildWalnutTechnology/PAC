FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN --mount=type=cache,id=pac-npm,target=/root/.npm/_cacache npm ci --prefer-offline --no-audit --no-fund

FROM deps AS production-deps
RUN npm prune --omit=dev --no-audit --no-fund

FROM deps AS build
COPY . .
ARG GOMAXPROCS
RUN --mount=type=cache,id=pac-paper-build,target=/app/node_modules/.cache,sharing=locked \
    NODE_COMPILE_CACHE=/app/node_modules/.cache/node npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080 OPENPAPER_HOST=0.0.0.0 OPENPAPER_DATA_DIR=/data
COPY --from=production-deps /app/node_modules ./node_modules
COPY server ./server
RUN mkdir -p /data && chown node:node /data
COPY --from=build /app/dist ./dist
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "server/index.mjs"]
