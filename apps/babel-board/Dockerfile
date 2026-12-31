FROM node:22.23.1-slim AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY apps/babel-board/package.json apps/babel-board/package.json
RUN pnpm --filter @babel/board-server install --frozen-lockfile --prod --ignore-scripts
COPY apps/babel-board/src apps/babel-board/src
RUN pnpm --filter @babel/board-server deploy --prod --legacy /out \
 && cd /out && node -e "if (require('@vercel/board/package.json').version !== '0.89.0') process.exit(1)"

FROM node:22.23.1-slim
ENV NODE_ENV=production PORT=3000 BOARD_DATA_DIR=/data
WORKDIR /app
COPY --from=build /out/ ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "src/server.mjs"]
