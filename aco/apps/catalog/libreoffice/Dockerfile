FROM lscr.io/linuxserver/libreoffice:25.8.7.3-r0-ls12@sha256:2c7371433a759d1e76e785e57c7aa4b8230fa9b6b46e42e9318b158cd81a93d1 AS upstream

FROM --platform=$BUILDPLATFORM node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f AS build
WORKDIR /app
ADD --checksum=sha256:f47eb3912a8030a8ea634dd257d04872c288fa13a845beef121c1438aed28412 https://codeload.github.com/selkies-project/selkies/tar.gz/refs/tags/2.2.1 /tmp/selkies.tgz
ADD --checksum=sha256:78acfb4e9143916f0b9793496b83583c2698bd75da6609ea696632feeda07fe8 https://codeload.github.com/linuxserver/docker-baseimage-selkies/tar.gz/refs/tags/alpine324-a0686594-ls34 /tmp/base.tgz
RUN tar -xzf /tmp/selkies.tgz --strip-components=1 \
    && mkdir linuxserver && tar -xzf /tmp/base.tgz --strip-components=1 -C linuxserver \
    && git apply linuxserver/patches/*.patch \
    && npm --prefix addons/selkies-web-core ci --ignore-scripts --no-audit --no-fund \
    && npm --prefix addons/selkies-dashboard ci --ignore-scripts --no-audit --no-fund
COPY --from=upstream /etc/s6-overlay/s6-rc.d/init-selkies-config/run original/etc/s6-overlay/s6-rc.d/init-selkies-config/run
COPY --from=upstream /defaults/menu*.xml original/defaults/
COPY --from=upstream /usr/share/selkies/selkies-dashboard/index.html original/usr/share/selkies/selkies-dashboard/index.html
COPY Dockerfile SOURCES.md pac.patch pac-language.js localize.mjs bundle.mjs pac/
COPY locales/ pac/locales/
# Keep the packaged controller database, codecs, icons, CSS and fonts.
RUN git apply --whitespace=error pac/pac.patch \
    && node pac/localize.mjs \
    && (cd addons/selkies-web-core && node_modules/.bin/vite build) \
    && (cd addons/selkies-dashboard && node copy-core.js && node_modules/.bin/tsc -b && node_modules/.bin/vite build) \
    && node pac/bundle.mjs \
    && tar czf result/usr/share/selkies/selkies-dashboard/pac-locales.tar.gz \
       --exclude=node_modules --exclude=dist --exclude=public/selkies-core.js \
       LICENSE pyproject.toml addons/selkies-web-core addons/selkies-dashboard \
       addons/universal-touch-gamepad linuxserver pac original

FROM upstream
RUN for lang in de es fr ja ko pl pt_BR ru sv zh_CN; do \
      for module in svx sw sc sd; do \
        test -s "/usr/lib/libreoffice/program/resource/$lang/LC_MESSAGES/$module.mo" || exit 1; \
      done; \
    done
COPY --from=build /app/result/ /
