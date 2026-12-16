FROM node:22-alpine AS web-build
WORKDIR /src
COPY package.json index.html vite.config.ts tsconfig.json tsconfig.app.json ./
COPY apps/web ./apps/web
RUN npm install --no-audit --no-fund && npm run build

FROM golang:1.24-alpine AS gateway-build
WORKDIR /src
COPY apps/gateway/go.mod ./
COPY apps/gateway/main.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /gateway .

FROM alpine:3.22
RUN apk add --no-cache ca-certificates tzdata
COPY --from=gateway-build /gateway /usr/local/bin/cinematic-gateway
COPY --from=web-build /src/dist /app/web
ENV LISTEN_ADDR=:8080 STATIC_DIR=/app/web JELLYFIN_URL=http://jellyfin:8096
EXPOSE 8080
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/cinematic-gateway"]
