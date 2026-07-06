# syntax=docker/dockerfile:1
# Multi-stage build — the host machine needs Docker and nothing else.
# Both base images are official multi-arch (amd64 / arm64): same commands
# work on Linux, macOS (Intel & Apple Silicon), and Windows.

# ---------- deps: node_modules only; also the image dev/test run in --------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# chown so compose services can run as the unprivileged `node` user and
# vite can still write its cache into the node_modules volume
RUN npm ci --no-audit --no-fund && chown -R node:node /app

# ---------- build: tests are the gate, then the static site ----------------
FROM deps AS build
COPY astro.config.mjs tsconfig.json ./
COPY src ./src
# a failing test fails the image build — no green gate, no artifact
RUN npm test && npm run build

# ---------- dist: bare artifact export ---------------------------------
# docker build --target dist --output dist .   -> dist/ on the host, no server
FROM scratch AS dist
COPY --from=build /app/dist /

# ---------- serve: production static server (default target) ---------------
FROM nginx:1.27-alpine AS serve
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
