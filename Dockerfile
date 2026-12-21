# --- Build stage ---
FROM node:22-alpine AS builder

WORKDIR /app

# Copy only dependency files for layer caching
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

# Copy source and build
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# --- Hosted tracing packages (installed for this image only) ---
FROM node:22-alpine AS hosted

WORKDIR /hosted

COPY hosted/package.json hosted/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# --- Production stage ---
FROM node:22-alpine AS production

# Security: non-root user
RUN addgroup -S mcpgroup && adduser -S mcpuser -G mcpgroup

WORKDIR /app

# Production dependencies only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Copy built code
COPY --from=builder /app/build ./build

# Tracing packages sit in build/node_modules, which Node resolves before
# /app/node_modules, so they never mix with the app's own dependencies.
COPY --from=hosted /hosted/node_modules ./build/node_modules

# Express and its dependencies branch on this: among other things, it keeps the
# default error handler from serializing stack traces into responses. The JSON
# parse-error handler covers that case explicitly; this is the belt-and-braces.
ENV NODE_ENV=production

# Switch to non-root user
USER mcpuser

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

EXPOSE 3000

# Default: Streamable HTTP transport
CMD ["node", "--import", "./build/instrumentation.js", "build/index.js", "--transport", "streamable-http", "--port", "3000"]
