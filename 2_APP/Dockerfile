FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    GPASS_DB_PATH=/app/data/gpass.sqlite

WORKDIR /app
# Install production dependencies for both workspaces from the root lockfile.
COPY package.json package-lock.json .npmrc ./
COPY frontend/package.json frontend/package.json
COPY backend/package.json backend/package.json
RUN npm ci --omit=dev && mkdir -p /app/data && chown -R node:node /app/data

# Frontend: copy src and build dist/ (a plain copy; no bundler).
COPY frontend/build.mjs frontend/build.mjs
COPY frontend/src frontend/src
RUN node frontend/build.mjs

COPY backend/src backend/src
USER node
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "backend/src/server.mjs"]
