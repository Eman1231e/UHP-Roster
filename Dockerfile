FROM node:24-bookworm-slim AS tested
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY fixtures ./fixtures
COPY test ./test
RUN npm test

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=tested /app/package.json ./package.json
COPY --from=tested /app/src ./src
ENV NODE_ENV=production DATA_DIR=/data
CMD ["node", "src/index.js"]
