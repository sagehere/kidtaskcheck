FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY index.html tsconfig.json types.d.ts vite.config.mjs ./
COPY src ./src
COPY public ./public
COPY scripts/sync-domain.mjs ./scripts/sync-domain.mjs
RUN npm run check:domain && npm run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY src/lib/domain.js ./src/lib/domain.js
COPY server ./server
COPY scripts ./scripts
COPY migrations ./migrations
RUN find server scripts -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} + \
  && mkdir -p /app/data \
  && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server/index.mjs"]
