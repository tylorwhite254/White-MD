FROM node:22-bookworm-slim

WORKDIR /app

# ffmpeg turns voice replies into real WhatsApp voice notes (optional, the bot works without it)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY assets ./assets
COPY MENU.js ./MENU.js
COPY .env.example ./.env.example

ENV DATA_DIR=/app/data
RUN mkdir -p /app/data/auth_info
# Railway does not support Dockerfile VOLUME instructions. Configure a Railway
# Volume mounted at /app/data in the service settings when persistent sessions
# are required; DATA_DIR remains configurable through the environment.
ENV BOT_MODE=multi

EXPOSE 3000

# Start Node directly (not through npm) so the stop signal reaches the bot and it saves its login first.
CMD ["node", "src/start.js"]
