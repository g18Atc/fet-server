# Stage 1: Install dependencies, download pinned FET CLI, and compile TypeScript
FROM node:20-bookworm-slim AS builder

ARG FET_VERSION=7.14.0
ARG FET_ARCHIVE_SHA256=""

ENV FET_VERSION=${FET_VERSION}
ENV FET_ARCHIVE_SHA256=${FET_ARCHIVE_SHA256}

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

# Stage 2: Minimal hardened production runtime
FROM node:20-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV QT_QPA_PLATFORM=offscreen
ENV PORT=3000

WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates libglib2.0-0 libgomp1 && \
    rm -rf /var/lib/apt/lists/*

COPY --from=builder --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/fet-engine ./fet-engine
COPY --from=builder --chown=node:node /app/db ./db
COPY --from=builder --chown=node:node /app/migrations ./migrations
COPY --from=builder --chown=node:node /app/examples ./examples

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
