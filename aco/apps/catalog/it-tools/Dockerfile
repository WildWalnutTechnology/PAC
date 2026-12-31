FROM --platform=$BUILDPLATFORM node:22-bookworm AS build
WORKDIR /app
ADD https://github.com/CorentinTh/it-tools.git#7ca59331784bfe564cfbca2a5b1971ea7ae82735 .
ENV CI=true VITE_VERCEL_ENV=production
COPY deps.patch ./
RUN git apply --whitespace=error deps.patch && npm install --global pnpm@8.15.3 \
    && pnpm install --frozen-lockfile --ignore-scripts
COPY pac.patch ./
COPY language.ts phone.ts cron-vi.ts editor.ts tool-layout.css src/pac/
COPY locales/ pac/locales/
COPY localize.mjs editor-plugin.ts Dockerfile pac/
RUN git apply --whitespace=error pac.patch && node pac/localize.mjs \
    && tar --exclude=.git --exclude=node_modules --exclude=dist -czf /tmp/it-tools-source.tar.gz . \
    && pnpm exec vue-tsc -p tsconfig.app.json --noEmit --composite false \
    && NODE_OPTIONS=--max-old-space-size=4096 pnpm exec vite build

FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
COPY --from=build /app/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY --from=build /app/LICENSE /tmp/it-tools-source.tar.gz /usr/share/nginx/html/
