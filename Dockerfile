# Runs Freshbos outside Cloudflare, in workerd. See docs/docker.md.
FROM node:24-trixie-slim AS base
# workerd doesn't start without system CA certificates.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS build
WORKDIR /src
RUN npm install -g pnpm@12.29.0
COPY . .
ARG GITHUB_SHA
RUN pnpm install --frozen-lockfile && pnpm run build
# The variables the app reads (src/server/runtime/env.ts), and the Miniflare version it was built with.
RUN set -eu; out=.cloudflare/output/v1/workers/default; \
    grep -oE '^  [A-Z][A-Z0-9_]+\?: string' src/server/runtime/env.ts | grep -oE '[A-Z][A-Z0-9_]+' > "$out/vars.txt"; \
    test -s "$out/vars.txt"; \
    find "$out" -name '*.map' -delete; \
    grep -oE '^  miniflare@[0-9.]+' pnpm-lock.yaml | head -n1 | tr -d ' ' > /miniflare; \
    test -s /miniflare

FROM base
WORKDIR /app
COPY --from=build /miniflare /tmp/miniflare
RUN npm install --omit=dev --no-audit --no-fund "$(cat /tmp/miniflare)" && npm cache clean --force
COPY --from=build /src/.cloudflare/output/v1/workers/default ./worker
COPY docker/server.mjs ./server.mjs
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production
VOLUME /data
EXPOSE 8080
CMD ["node", "server.mjs"]
