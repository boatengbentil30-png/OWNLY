FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs app.js index.html style.css ./
CMD ["node", "server.mjs"]

