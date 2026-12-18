FROM golang:1.23-alpine AS builder
WORKDIR /src

COPY go.mod ./
COPY . .
RUN go mod tidy && CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/visguard-api ./cmd/server

FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata \
    && adduser -D -u 10001 appuser \
    && mkdir -p /data/artifacts \
    && chown -R appuser:appuser /data

WORKDIR /app
COPY --from=builder /out/visguard-api /app/visguard-api
USER appuser

EXPOSE 8080
ENTRYPOINT ["/app/visguard-api"]
