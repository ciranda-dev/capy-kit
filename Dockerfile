# syntax=docker/dockerfile:1

# Holepunch's native modules come prebuilt for every platform, so dependencies installed without scripts run on either architecture
FROM --platform=$BUILDPLATFORM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS deps
WORKDIR /app
# git: npm takes capy-watch-gateway from its repository, at the commit in package-lock.json
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && mkdir /data

FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818
LABEL org.opencontainers.image.source=https://github.com/ciranda-dev/capy-kit \
      org.opencontainers.image.description="Your company's own Capy network pieces, with Holepunch's services" \
      org.opencontainers.image.licenses=AGPL-3.0-only
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY bin ./bin
COPY lib ./lib
COPY --from=deps --chown=node:node --chmod=0700 /data /data
USER node
ENV CAPY_KIT_DATA=/data
VOLUME /data
ENTRYPOINT ["node", "/app/bin/capy-kit.js", "run"]
CMD ["relay"]
