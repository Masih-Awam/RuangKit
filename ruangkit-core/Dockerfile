# Multi-stage build for RuangKitCore (Go 1.22 — Pure Go SQLite, zero CGO)
FROM golang:1.22-alpine AS builder
WORKDIR /src
RUN apk add --no-cache ca-certificates git
COPY go.mod ./
COPY . .
RUN go mod tidy && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/ruangkit-core ./cmd/ruangkit-core

FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata wget \
  && addgroup -S ruangkit \
  && adduser -S -G ruangkit ruangkit \
  && mkdir -p /app/data \
  && chown -R ruangkit:ruangkit /app

WORKDIR /app
USER ruangkit

ENV PORT=8080
ENV CORE_DB_PATH=/app/data/ruangkit-core.db
VOLUME ["/app/data"]

COPY --from=builder /out/ruangkit-core /app/ruangkit-core

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/health" >/dev/null || exit 1

ENTRYPOINT ["/app/ruangkit-core"]
