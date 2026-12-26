# Stage 1: Build client bundle
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json bun.lock* package-lock.json* ./
RUN npm install --legacy-peer-deps
COPY . .
RUN npm run build

# Stage 2: Production runtime (strictly UTC, persistent /app/data volume)
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV TZ=UTC
ENV DRY_RUN=true
ENV HOST=0.0.0.0
ENV PORT=3000

WORKDIR /app
COPY package.json bun.lock* package-lock.json* ./
RUN npm install --legacy-peer-deps
COPY --from=builder /app/dist ./dist
COPY server.ts tsconfig.json ./
COPY server ./server
COPY shared ./shared
COPY src/db ./src/db
COPY src/lib ./src/lib
COPY src/utils ./src/utils
COPY src/types ./src/types
COPY scripts ./scripts

RUN mkdir -p /app/data && chown -R node:node /app
USER node

VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/sources').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npx", "tsx", "server.ts", "--host", "0.0.0.0", "--port", "3000"]
