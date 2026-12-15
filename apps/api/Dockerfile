# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/print-agent/package.json apps/print-agent/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY db/package.json db/package.json
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build:deps \
  && pnpm --filter @barpos/api build \
  && pnpm --filter @barpos/api deploy --prod /out

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
