FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
ADD https://github.com/nexu-io/opentv.git#61fbbddedae7149d81bcac8d91f1f41210121430 .
COPY pac.patch /tmp/pac.patch
COPY locales.patch /tmp/locales.patch
COPY pac.png web/src/assets/brands/pac.png
RUN apt-get update && apt-get install -y --no-install-recommends patch \
    && patch -p1 --batch < /tmp/pac.patch \
    && patch -p1 --batch < /tmp/locales.patch
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY pac-text.ts shared/pac-text.ts
COPY pac-locale.ts web/src/i18n/pac-locale.ts
COPY locales/ web/src/i18n/pac/
COPY localize.mjs ./
RUN node localize.mjs && npm run build \
    && rm -rf node_modules

FROM mwader/static-ffmpeg:7.1.1@sha256:11a44711684c0b9f754c047dcd64235b8b52deab251bd0e0a86f22faa160749c AS media
FROM node:22-bookworm-slim
COPY --from=media /ffmpeg /ffprobe /usr/local/bin/
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk ca-certificates \
    && rm -rf /var/lib/apt/lists/* && mkdir /data && chown node:node /data
WORKDIR /app
COPY --from=build /app/ ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY gateway.mjs router.mjs ./
ENV HOME=/data NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "--experimental-strip-types", "gateway.mjs"]
