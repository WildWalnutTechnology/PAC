FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 PAC_DATA_DIR=/data
WORKDIR /opt/apps/art
COPY --from=sdk package.json /opt/app-sdk/package.json
COPY --from=sdk src /opt/app-sdk/src
COPY package.json package-lock.json ./
# PDF.js runs in the browser and does not require the optional native canvas package.
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
COPY pac-app.json ./
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "src/server.js"]
