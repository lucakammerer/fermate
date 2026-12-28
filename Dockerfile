FROM --platform=$BUILDPLATFORM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/mcp/package.json packages/mcp/
COPY packages/cli/package.json packages/cli/
COPY packages/anki/package.json packages/anki/
COPY packages/importers/package.json packages/importers/
COPY plugins/obsidian/package.json plugins/obsidian/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @fermate/web build && pnpm --filter @fermate/cli build

FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache su-exec && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* && install -d -o node -g node /vault
COPY --from=build /app/packages/cli/dist ./
COPY scripts/entrypoint.sh /usr/local/bin/entrypoint
ENV FERMATE_VAULT=/vault NODE_ENV=production
EXPOSE 4747
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s CMD wget -qO /dev/null http://127.0.0.1:4747/api/health
# It gives up root before the server starts.
ENTRYPOINT ["entrypoint"]
CMD ["serve", "--host", "0.0.0.0", "--port", "4747"]
