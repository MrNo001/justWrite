# JustWrite has no dependencies, so the image is just Node plus the source.
FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts

# Listen on all interfaces inside the container; compose decides what the
# host exposes. All state lives in /data (mount it).
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data
# The image's "node" user is uid 1000, which owns the data folder on the host.
RUN mkdir -m 0700 /data && chown node:node /data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/login').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# main.js handles SIGTERM itself, so node can run as PID 1.
CMD ["node", "src/main.js"]
