FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /workspace
RUN npm install --global pnpm@12.26.0
COPY . .
RUN pnpm install --frozen-lockfile
ARG OD_MOTION_TARBALL
ARG OD_MOTION_SOURCE
RUN if [ -n "$OD_MOTION_TARBALL" ]; then \
      pnpm compose:motion --tarball "$OD_MOTION_TARBALL" && \
      mv .compose/dist apps/shell/dist && \
      rm -rf apps/shell/dist/.vite && \
      cp compose/registry.motion.json registry/products.json && \
      pnpm --filter @opendesignai/gateway build; \
    else \
      pnpm --filter '@opendesignai/gateway...' --filter '@opendesignai/shell...' -r run build; \
    fi
RUN node scripts/build-gateway-inventory.ts apps/shell/dist release-manifest.json "$OD_MOTION_TARBALL" "$OD_MOTION_SOURCE"
RUN pnpm --filter @opendesignai/gateway deploy --prod --legacy /runtime
RUN mkdir -p .compose/asset-history && node scripts/retain-shell-assets.ts apps/shell/dist .compose/asset-history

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
