# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_IMAGE} AS build
ENV CI=true \
    PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
ENV PATH=/pnpm:$PATH
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY e2e/package.json ./e2e/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@ayumi-cx/api..." --filter "ayumi-cx-workspace"
RUN pnpm --filter @ayumi-cx/core run build \
 && pnpm --filter @ayumi-cx/api run build \
 && pnpm --filter @ayumi-cx/api deploy --prod --ignore-scripts /deploy

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=8787 \
    AYUMI_STATIC_DIR=/app/static
WORKDIR /app
COPY --from=build /deploy/node_modules /app/node_modules
COPY --from=build /repo/packages/api/dist/server/index.mjs /app/dist/server/index.mjs
COPY --from=build /repo/packages/api/dist/push-worker/index.mjs /app/dist/push-worker/index.mjs
COPY --from=build /repo/packages/api/dist/export-worker/index.mjs /app/dist/export-worker/index.mjs
COPY --from=build /repo/packages/api/dist/email/index.mjs /app/dist/email/index.mjs
COPY build/static /app/static
USER node
EXPOSE 8787
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "/app/dist/server/index.mjs"]
