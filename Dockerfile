FROM oven/bun:1.3.14

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY src ./src
RUN mkdir -p /data && chown bun:bun /data

ENV SUWAPPU_ARB_STATE_DIR=/data
USER bun
VOLUME ["/data"]

# One bounded, read-only scan by default. An operator must opt into a
# continuous watch loop so a container restart cannot silently create spend.
CMD ["bun", "src/index.ts", "scan", "--json", "--fail-on-degraded"]
