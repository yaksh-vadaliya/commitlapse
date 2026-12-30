# The API, the dispatcher and the proxy. Build from the project's root.
FROM node:24-trixie-slim AS site
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY web ./
RUN npx astro build

FROM node:24-trixie-slim AS packages
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit

FROM node:24-trixie-slim AS base
WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src

FROM base AS api
COPY --from=site /web/dist /site
ENV SITE_DIR=/site
USER node
CMD ["node", "src/api.ts"]

FROM base AS proxy
USER node
CMD ["node", "src/proxy.ts"]

FROM base AS dispatcher
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
CMD ["node", "src/dispatcher.ts"]
