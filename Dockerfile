# Stage 1: Install production-only Node dependencies cleanly
FROM node:20-bookworm-slim AS deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# Stage 2: Install dev dependencies, verify pinned FET 7.14.0 SHA-256, and compile TypeScript
FROM node:20-bookworm-slim AS builder

ARG FET_VERSION=7.14.0
ARG FET_ARCHIVE_SHA256=b632e3301113482b0c08b793b0978f1b6b0f3d77fe296bca7725813c904e4935
ARG FET_MIRROR_URLS=""

ENV FET_VERSION=${FET_VERSION}
ENV FET_ARCHIVE_SHA256=${FET_ARCHIVE_SHA256}
ENV FET_MIRROR_URLS=${FET_MIRROR_URLS}

WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates xz-utils && \
    rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
COPY db ./db
COPY migrations ./migrations
COPY examples ./examples

RUN npm run build

# Stage 3: Shared minimal hardened runtime base (non-root node user + offscreen Qt libs)
FROM node:20-bookworm-slim AS runtime-base

ENV NODE_ENV=production
ENV QT_QPA_PLATFORM=offscreen
ENV PORT=3000

WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates libglib2.0-0 libgomp1 && \
    rm -rf /var/lib/apt/lists/*

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/fet-engine ./fet-engine
COPY --from=builder --chown=node:node /app/db ./db
COPY --from=builder --chown=node:node /app/migrations ./migrations
COPY --from=builder --chown=node:node /app/examples ./examples

USER node

# Target A: Decoupled HTTP API server
FROM runtime-base AS api

ENV PROCESS_ROLE=api
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/api.js"]

# Target B: Decoupled BullMQ + fet-cl solver worker
FROM runtime-base AS worker

ENV PROCESS_ROLE=worker

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const fs=require('fs'); fs.accessSync('/app/fet-engine/bin/fet-cl', fs.constants.X_OK);"

CMD ["node", "dist/workerProcess.js"]

# Default Target: Combined API + worker runtime
FROM runtime-base AS runtime

ENV PROCESS_ROLE=all
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]
