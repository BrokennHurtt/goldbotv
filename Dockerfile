FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

RUN pip3 install --break-system-packages fastapi "uvicorn[standard]" websockets cryptography python-telegram-bot

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .

ENV PORT=10000
EXPOSE 10000

CMD ["sh","-c","printenv | grep -E '^(FABLE_|EXN_|ANTHROPIC_)' > .env; PYTHONUNBUFFERED=1 python3 -m uvicorn bridge:app --host 127.0.0.1 --port 5001 > /tmp/bridge.log 2>&1 & PYTHONUNBUFFERED=1 python3 bot.py > /tmp/bot.log 2>&1 & node server.js"]
