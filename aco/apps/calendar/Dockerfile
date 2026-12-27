# Build from the repo root (the SDK comes in through a named build context):
#   docker build --build-context sdk=aco/app-sdk -t localhost/pac-community/calendar:dev aco/apps/calendar
FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 PAC_LISTEN_HOST=0.0.0.0 PAC_DATA_DIR=/data
WORKDIR /app
COPY --from=sdk package.json /app/node_modules/@t3tools/pac-app-sdk/package.json
COPY --from=sdk src /app/node_modules/@t3tools/pac-app-sdk/src
COPY package.json pac-app.json ./
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "src/server.js"]
