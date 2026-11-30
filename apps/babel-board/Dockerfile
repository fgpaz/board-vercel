FROM node:22.23.1-slim AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/board/package.json packages/board/package.json
COPY apps/babel-board/package.json apps/babel-board/package.json
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @vercel/board build
RUN pnpm --filter @babel/board-server deploy --prod --legacy /out

FROM node:22.23.1-slim
ENV NODE_ENV=production PORT=3000 BOARD_DATA_DIR=/data
WORKDIR /app
COPY --from=build /out/ ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "src/server.mjs"]
