FROM oven/bun:1.5.0

WORKDIR /app

COPY . .
RUN bun install --frozen-lockfile --production

ENV NODE_ENV=production
CMD ["bun", "apps/discord-bot/src/index.ts"]
