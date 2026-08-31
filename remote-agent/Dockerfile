# Remote Agent daemon. Build context is remote-agent/:
#   docker build -f remote-agent/Dockerfile remote-agent
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/aiops-agent ./cmd/aiops-agent

FROM alpine:3.21
RUN apk add --no-cache ca-certificates
COPY --from=build /out/aiops-agent /usr/local/bin/aiops-agent

# Runs as root: reading /proc for other processes and tailing /var/log needs it.
# The agent can still only run its compiled-in allowlist (internal/actions).
EXPOSE 9101
ENTRYPOINT ["/usr/local/bin/aiops-agent"]
