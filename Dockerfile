# Production image for RuangKit Cloud Backend + compiled Web UI
ARG NODE_IMAGE=node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

FROM ${NODE_IMAGE} AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY apps/server/package.json apps/server/tsconfig.json ./apps/server/
COPY apps/web/package.json apps/web/tsconfig.json ./apps/web/

RUN npm ci

COPY packages/contracts/src ./packages/contracts/src
COPY apps/server/src ./apps/server/src
COPY apps/web/index.html apps/web/vite.config.ts ./apps/web/
COPY apps/web/src ./apps/web/src
COPY scripts/generate-third-party-notices.mjs ./scripts/

RUN npm run build:contracts \
  && npm run build -w @ruangkit/web \
  && npx tsc --project apps/server/tsconfig.json --noEmit false --emitDeclarationOnly false --rewriteRelativeImportExtensions true --outDir apps/server/dist \
  && node scripts/generate-third-party-notices.mjs --target app --out /app/THIRD_PARTY_NOTICES_APP.txt \
  && npm prune --omit=dev

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

# Install PostgreSQL 17 client tools (pg_dump / pg_restore) for artifact-only backup/restore,
# upgrade Alpine base packages, and remove unused npm/corepack from the runtime image.
RUN apk upgrade --no-cache \
  && apk add --no-cache postgresql17-client \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
  && mkdir -p /backups \
  && chown node:node /backups

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=builder --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=builder --chown=node:node /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --chown=node:node LICENSE NOTICE THIRD_PARTY_NOTICES.md ./
COPY --from=builder --chown=node:node /app/THIRD_PARTY_NOTICES_APP.txt ./THIRD_PARTY_NOTICES_APP.txt
COPY --chown=node:node scripts/pg-backup.mjs scripts/migrate-sqlite-to-pg.mjs ./scripts/

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

ENTRYPOINT ["node", "apps/server/dist/server.js"]
