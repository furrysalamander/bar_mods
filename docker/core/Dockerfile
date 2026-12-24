FROM oven/bun:1.5.0

WORKDIR /app

COPY . .
RUN bun install --frozen-lockfile && bun run build

ENV NODE_ENV=production \
    BAR_WEB_DIST=/app/apps/web/dist \
    PORT=8787 \
    HOST=0.0.0.0

EXPOSE 8787

CMD ["bun", "apps/core/src/index.ts"]
