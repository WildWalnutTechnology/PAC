FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 PAC_DATA_DIR=/data
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY server.mjs index.html ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs", "--container"]
