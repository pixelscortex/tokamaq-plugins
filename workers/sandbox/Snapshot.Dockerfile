# Build as a private linux/amd64 Daytona snapshot. No account data in this image.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates ripgrep \
    && npm install -g @openai/codex@0.177.3 @anthropic-ai/claude-code@2.1.346
# Keep in sync with plugins/antigravity/src/server/releases.ts.
RUN curl -fsSL https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-x64/cli_linux_x64.tar.gz -o /tmp/agy.tgz \
    && echo 'c1a8daa2fba8a7e03d2281c524bf48ff8f76d83d8f91b8dda24d9638b913eed3c98a83bc7b2d3e46ca285ce908bc363ac0d04332a37b53ffa24bab989f892c26  /tmp/agy.tgz' | sha512sum -c - \
    && tar -xOzf /tmp/agy.tgz --wildcards '*antigravity' > /usr/local/bin/agy \
    && chmod 755 /usr/local/bin/agy && unlink /tmp/agy.tgz
USER node
WORKDIR /home/node
RUN codex --version && claude --version && agy --version
