FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install --global pnpm@12.14.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .pnpmfile.cjs ./
COPY patches ./patches
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/shared/package.json ./packages/shared/
COPY apps/control/package.json ./apps/control/
RUN pnpm install --filter '@ocean/control...' --prod --frozen-lockfile
COPY packages/contracts/src/control.ts ./packages/contracts/src/control.ts
COPY packages/shared/src/semver.ts ./packages/shared/src/semver.ts
COPY apps/control/src ./apps/control/src
COPY apps/control/public ./apps/control/public
RUN mkdir /data && chown node:node /data
USER node
ENV CONTROL_HOST=0.0.0.0 CONTROL_DATA_DIR=/data
EXPOSE 4100
CMD ["node", "apps/control/src/main.ts"]
