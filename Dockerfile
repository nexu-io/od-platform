FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /workspace
RUN npm install --global pnpm@12.26.0
COPY . .
RUN pnpm install --frozen-lockfile
ARG OD_APP_COMPOSITION
ARG OD_MOTION_TARBALL
ARG OD_MOTION_SOURCE
ARG OD_PLATFORM_SOURCE
ENV OD_PLATFORM_SOURCE=$OD_PLATFORM_SOURCE
RUN if [ "$OD_APP_COMPOSITION" = "1" ]; then \
      test -z "$OD_MOTION_TARBALL" && \
      pnpm --filter '@opendesignai/shell^...' --filter '@opendesignai/gateway...' -r run build && \
      node scripts/compose-apps.ts --out-dir /workspace/apps/shell/dist --registry-out /workspace/registry/products.json --symbols-dir /workspace/.compose/shell-symbols; \
    elif [ -n "$OD_MOTION_TARBALL" ]; then \
      pnpm compose:motion --tarball "$OD_MOTION_TARBALL" --symbols-dir /workspace/.compose/shell-symbols && \
      mv .compose/dist apps/shell/dist && \
      rm -rf apps/shell/dist/.vite && \
      cp compose/registry.motion.json registry/products.json && \
      pnpm --filter @opendesignai/gateway build; \
    else \
      OD_SYMBOLS_DIR=/workspace/.compose/shell-symbols pnpm --filter '@opendesignai/gateway...' --filter '@opendesignai/shell...' -r run build; \
    fi
RUN node scripts/build-gateway-inventory.ts apps/shell/dist release-manifest.json "$OD_MOTION_TARBALL" "$OD_MOTION_SOURCE" /workspace/.compose/shell-symbols
RUN pnpm --filter @opendesignai/gateway deploy --prod --legacy /runtime

FROM scratch AS symbols
COPY --from=build /workspace/.compose/shell-symbols/ /

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS runtime
WORKDIR /app
COPY --from=build /workspace/apps/gateway/dist/ ./dist/
COPY --from=build /runtime/node_modules/ ./node_modules/
COPY --from=build /workspace/apps/shell/dist/ ./shell/
COPY --from=build /workspace/release-manifest.json ./
COPY --from=build /workspace/registry/products.json /workspace/registry/campaigns.json ./registry/
ENV NODE_ENV=production \
    PORT=8787 \
    OD_SHELL_DIR=/app/shell \
    OD_REGISTRY_PATH=/app/registry/products.json \
    OD_CAMPAIGNS_PATH=/app/registry/campaigns.json
USER node
EXPOSE 8787
CMD ["node", "dist/main.mjs"]
