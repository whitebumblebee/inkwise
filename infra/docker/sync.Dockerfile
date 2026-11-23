# apps/sync: Node service on Cloud Run. npm deps installed with pnpm deploy; @inkwise/* bundled.
FROM node:24-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@inkwise/sync..."
RUN pnpm --filter @inkwise/sync build
RUN pnpm --filter @inkwise/sync deploy --prod /out && cp -R apps/sync/dist /out/dist

FROM node:24-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build /out ./
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/main.js"]
