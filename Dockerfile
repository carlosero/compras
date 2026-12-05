# syntax=docker/dockerfile:1

# ---- deps: all packages (none of them native, so no build tools)
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- build: client (Vite) and server (tsup) into dist/
FROM deps AS build
COPY . .
RUN npm run build

# ---- prod-deps: only what the server needs at runtime
FROM deps AS prod-deps
RUN npm prune --omit=dev --no-audit --no-fund

# ---- runtime
FROM node:24-bookworm-slim AS runtime
# DATABASE_URL and APP_URL come from Coolify. Everything else lives in Postgres.
ENV NODE_ENV=production \
  PORT=3000
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/server/index.js"]
