# Web — HANYA development lokal (produksi = Vercel). Build context: folder web/ ini.
FROM node:22-slim

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY . .

ENV NODE_ENV=development
EXPOSE 8080
CMD ["node", "dev-server.js"]
