FROM --platform=$BUILDPLATFORM node:24-bookworm AS build
WORKDIR /app
ADD https://github.com/excalidraw/excalidraw.git#b2b2815954f6561f0980bef8997750dabec16e87 .
ENV CI=true
RUN yarn install --frozen-lockfile --ignore-scripts --non-interactive --network-timeout 600000
COPY pac.patch localize.mjs ./
COPY locales/ pac-locales/
RUN git apply --whitespace=error pac.patch && node localize.mjs && yarn build:app:docker

FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
COPY --from=build /app/excalidraw-app/build/ /usr/share/nginx/html/
COPY --from=build /app/LICENSE /usr/share/nginx/html/
HEALTHCHECK CMD wget -q -O /dev/null http://localhost || exit 1
