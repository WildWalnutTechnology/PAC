FROM freshrss/freshrss:1.31.0@sha256:31b0acfcb8e11600aa6ce697ff8d9d7ea620c85d766e5e764f487b433d20d066
WORKDIR /var/www/FreshRSS
COPY Dockerfile localize.php source.json pac/
COPY locales/ pac/locales/
# Capture the unmodified PHP sources and the build inputs before installation.
# The data volume and the container environment are never part of the archive.
RUN tar -czf /tmp/pac-freshrss-source.tar.gz --exclude=./data --exclude=./Docker/env.txt . \
    && php pac/localize.php \
    && mv /tmp/pac-freshrss-source.tar.gz p/
