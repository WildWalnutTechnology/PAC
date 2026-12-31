FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
COPY --from=pac-window /install.sh /opt/pac-window/install.sh
ARG VLC_DEB_VERSION=3.0.24-0+deb12u1
RUN /opt/pac-window/install.sh "vlc=$VLC_DEB_VERSION" vlc-l10n vlc-plugin-access-extra vlc-plugin-fluidsynth \
    vlc-plugin-jack vlc-plugin-notify vlc-plugin-samba vlc-plugin-skins2 vlc-plugin-svg \
    vlc-plugin-video-splitter vlc-plugin-visualization pulseaudio pulseaudio-utils \
    gstreamer1.0-pulseaudio gstreamer1.0-plugins-good gstreamer1.0-plugins-base python3-gst-1.0
COPY --from=pac-window / /opt/pac-window/
COPY sound.py /opt/pac-window/sound.py
COPY program /usr/local/bin/pac-program
ENV PAC_PROGRAM=vlc PAC_AUDIO=on XPRA_SOUND_COMMAND="/usr/bin/python3 -I /opt/pac-window/sound.py"
EXPOSE 3000
ENTRYPOINT ["/opt/pac-window/start"]
