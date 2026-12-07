FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci || npm install
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV ORIVEL_HOME=/data NODE_ENV=production
COPY --from=build /app /app
VOLUME /data
EXPOSE 9000
CMD ["node", "bin/orivel.js", "start"]
