FROM node:22-bookworm-slim

# ffmpeg - video montaj, yt-dlp - YouTube, fonts - subtitr shrifti
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip fonts-dejavu-core ca-certificates \
 && pip3 install --no-cache-dir --break-system-packages "yt-dlp[default]" \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src

ENV NODE_ENV=production DATA_DIR=/tmp/insta-bot
CMD ["node", "src/index.js"]
