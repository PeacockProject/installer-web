FROM golang:1.25-bookworm AS wasm
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY internal internal
COPY wasm wasm
COPY build.sh .
RUN mkdir src public && sh build.sh

FROM node:24-bookworm-slim AS frontend
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
COPY --from=wasm /app/src/wasm_exec.js src/
COPY --from=wasm /app/public/installer.wasm public/
RUN npm test && ./node_modules/.bin/vite build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=frontend /app/node_modules node_modules
COPY --from=frontend /app/dist dist
COPY network.js packages.js kali.js mirrors.js server.js package.json ./
ENV HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node","server.js"]
