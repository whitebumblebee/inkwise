# Cloud Run Job: applies packages/db/drizzle migrations, then exits.
FROM node:24-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@inkwise/db..."
RUN pnpm --filter @inkwise/db build:migrate
RUN pnpm --filter @inkwise/db deploy --prod /out && cp -R packages/db/dist /out/dist && cp -R packages/db/drizzle /out/drizzle

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
USER node
CMD ["node", "--enable-source-maps", "dist/migrate.js"]
