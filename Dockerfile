FROM node:22-alpine AS web-build

WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine

WORKDIR /app
RUN apk add --no-cache ffmpeg && mkdir -p /app/recordings && chown node:node /app/recordings

COPY package*.json ./
RUN npm ci --omit=dev

COPY --chown=node:node server.js ./
COPY --chown=node:node src ./src
COPY --chown=node:node db ./db
COPY --chown=node:node scripts/create-admin.js ./scripts/create-admin.js
COPY --chown=node:node public ./public
COPY --from=web-build --chown=node:node /web/dist ./web/dist
COPY --from=web-build --chown=node:node /web/node_modules/hls.js/dist/hls.min.js ./public/vendor/hls.min.js

COPY --from=web-build --chown=node:node /web/node_modules/livekit-client/dist/livekit-client.umd.js ./public/vendor/livekit-client.umd.js

USER node

EXPOSE 3000
CMD ["node", "server.js"]
