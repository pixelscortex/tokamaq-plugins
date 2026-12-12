# Build as a private linux/amd64 Daytona snapshot. No account data in this image.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates ripgrep \
    && npm install -g @openai/codex@0.177.3 @anthropic-ai/claude-code@2.1.346
USER node
WORKDIR /home/node
RUN codex --version && claude --version
