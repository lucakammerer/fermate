FROM node:24-slim AS build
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
COPY --from=build /app/packages/cli/dist ./
ENV FERMATE_VAULT=/vault NODE_ENV=production
RUN mkdir /vault && chown node:node /vault
VOLUME /vault
EXPOSE 4747
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO /dev/null http://127.0.0.1:4747/api/health
CMD ["sh", "-c", "if [ -n \"$FERMATE_DEMO\" ]; then node scripts/demo.js /vault --if-empty || exit; fi; node fermate.js init /vault > /dev/null && exec node fermate.js serve --host 0.0.0.0 --port 4747"]
