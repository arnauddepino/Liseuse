FROM node:22-alpine
WORKDIR /app
COPY merge.js server.js ./
ENV NODE_ENV=production DATA_DIR=/data PORT=8090
USER node
CMD ["node", "server.js"]
