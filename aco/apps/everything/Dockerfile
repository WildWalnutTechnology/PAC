FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS input-helper
RUN apt-get update && apt-get install -y --no-install-recommends gcc-mingw-w64-x86-64-posix
COPY input.c /src/input.c
RUN x86_64-w64-mingw32-gcc -Os -s -Wall -Wextra -Wl,--no-insert-timestamp /src/input.c -luser32 -o /input.exe
COPY resize.c /src/resize.c
RUN x86_64-w64-mingw32-gcc -Os -s -Wall -Wextra -Wl,--no-insert-timestamp /src/resize.c -mwindows -luser32 -o /resize.exe

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
COPY --from=pac-window /install.sh /opt/pac-window/install.sh
RUN /opt/pac-window/install.sh wine64 fonts-wine curl unzip \
 && curl -fsSL --retry 3 https://www.voidtools.com/Everything-1.4.1.1032.x64.zip -o /tmp/everything.zip \
 && echo '698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c  /tmp/everything.zip' | sha256sum -c - \
 && unzip -q /tmp/everything.zip -d /opt/everything && rm /tmp/everything.zip
COPY --from=pac-window / /opt/pac-window/
COPY selections.py /opt/pac-window/selections.py
COPY open.js /opt/everything/open.js
COPY resize.py /opt/everything/resize.py
COPY --from=input-helper /input.exe /opt/everything/input.exe
COPY --from=input-helper /resize.exe /opt/everything/resize.exe
COPY selections.js /usr/share/xpra/www/selections.js
RUN sed -i '/<\/body>/i\<script src="selections.js"></script>' /usr/share/xpra/www/index.html
COPY LICENSE.Everything /opt/everything/License.txt
COPY Everything.ini /opt/everything/Everything.ini
COPY program /usr/local/bin/pac-program
ENV PAC_PROGRAM=everything WINEPREFIX=/config/wine WINEDEBUG=-all WINEDLLOVERRIDES=mscoree,mshtml=
EXPOSE 3000
ENTRYPOINT ["/opt/pac-window/start"]
