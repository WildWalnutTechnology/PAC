# Build for the builder's CPU. The result is the same browser target on all ACO hosts.
FROM --platform=$BUILDPLATFORM rust:1.100.0-trixie@sha256:e84068000361bf3d4a5ba2b7647f62893528b1eb9f847d7a23b493f5ce8ea254 AS canvas
RUN apt-get update && apt-get install -y --no-install-recommends python3-fonttools && rm -rf /var/lib/apt/lists/* \
    && rustup target add wasm32-unknown-unknown
WORKDIR /canvas
COPY scripts/canvas ./scripts/canvas
RUN python3 -B scripts/canvas/build.py

FROM node:24-alpine AS build
WORKDIR /repo/aco/apps/slides
COPY --from=sdk . /repo/aco/app-sdk
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY scripts ./scripts
COPY --from=canvas /canvas/public/engine ./public/engine
RUN npm run build:assets
COPY public ./public

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install --no-install-recommends -y libreoffice-impress poppler-utils fonts-dejavu-core wget ca-certificates && rm -rf /var/lib/apt/lists/* && soffice --headless --version
ENV NODE_ENV=production PORT=8080 PAC_DATA_DIR=/data
WORKDIR /app
COPY --from=build /repo/aco/apps/slides/node_modules ./node_modules
RUN rm node_modules/@t3tools/pac-app-sdk
COPY --from=sdk . /app/node_modules/@t3tools/pac-app-sdk
COPY --from=build /repo/aco/apps/slides/public ./public
COPY src ./src
COPY package.json pac-app.json ./
RUN mkdir /data && chown node:node /data \
    && for file in /app/public/engine/fonts/*.ttf; do ln -s "$file" /usr/share/fonts/ || exit 1; done \
    && fc-cache /usr/share/fonts
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz > /dev/null || exit 1
CMD ["node", "src/server.js"]
