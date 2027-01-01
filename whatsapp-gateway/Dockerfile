FROM node:22-alpine AS dependencies

WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS runtime

WORKDIR /app
RUN apk add --no-cache libstdc++ su-exec \
  && mkdir -p /app/auth_info /data \
  && chown -R node:node /app

COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node incoming-sender.js inbound-claims.js ./
COPY --chown=node:node index.js gateway-app.js auth-state.js connection-recovery.js delivery-store.js backup-auth.js restore-auth.js backup-codec.js docker-entrypoint.sh ./
RUN chmod 0555 /app/docker-entrypoint.sh

ENV NODE_ENV=production
ENV PORT=8000
ENV AUTH_DB_PATH=/data/auth.sqlite
ENV DELIVERY_DB_PATH=/data/auth.sqlite
ENV LEGACY_AUTH_DIR=/app/auth_info

EXPOSE 8000
ENTRYPOINT ["/app/docker-entrypoint.sh"]
