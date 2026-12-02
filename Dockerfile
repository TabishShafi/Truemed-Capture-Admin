# Multi-stage build for the admin panel's Next.js standalone server.
#
# Deploy order: push migrations from the truemed-capture repo (it owns the
# schema) BEFORE updating this service. The startup schema probe
# (src/instrumentation.ts) marks the process degraded, and /api/health
# answers 503, until every migration it needs is present.

FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm i -g npm@10 && npm ci --no-audit --no-fund

FROM node:22-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Lint, types and the self-checks gate the image: a build that would fail
# them is not one to ship.
RUN npm run lint && npx next typegen && npx tsc --noEmit -p . && npm run test:unit && npm run build

FROM node:22-slim
WORKDIR /app
# Surfaced by /api/health as `build`, so a running task can be matched to a
# commit. Pass with `docker build --build-arg GIT_SHA=$(git rev-parse HEAD)`.
ARG GIT_SHA
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 GIT_SHA=$GIT_SHA
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
