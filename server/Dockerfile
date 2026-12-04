# Reuse this image for the API, BullMQ worker and optional local Telegram polling.
# Worker command: node dist/worker/index.js
#   docker build -f server/Dockerfile -t nessrin-server .      (build context: repository root)

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace=server
COPY server ./server
RUN npm run build --workspace=server

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace=server --omit=dev

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-core && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app /app
COPY --from=build /app/server/dist /app/server/dist
WORKDIR /app/server
USER node
EXPOSE 4000 4001
CMD ["node", "dist/api/index.js"]
