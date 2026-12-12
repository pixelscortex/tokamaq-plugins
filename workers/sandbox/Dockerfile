FROM node:24-bookworm-slim
WORKDIR /srv/coordinator
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY main.mjs job.mjs daytona.mjs launch.mjs ./
USER node
CMD ["node", "main.mjs"]
