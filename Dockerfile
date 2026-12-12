# Stage 1: Build backend & frontend
FROM node:24-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY web/package*.json ./web/
RUN npm --prefix web ci

COPY tsconfig.json ./
COPY server ./server
COPY web ./web

RUN npm run build

# Stage 2: Minimal production image (zero native addons, built-in node:sqlite)
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3080
ENV DATA_DIR=/app/data

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/web/dist ./web/dist

RUN mkdir -p /app/data/posters

EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3080/api/health || exit 1

CMD ["node", "dist/server/index.js"]
