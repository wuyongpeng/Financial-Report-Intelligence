# Eva's trimmed build of new-api. The source in this directory is AGPL-3.0, see LICENSE.
FROM golang:1.26-bookworm AS build
WORKDIR /src
ENV GOPROXY=https://goproxy.cn,direct CGO_ENABLED=0
COPY go.mod go.sum ./
# go.mod replaces these three modules with local directories, so they must exist
# before dependencies can be resolved.
# Each COPY keeps its directory: copying several at once would merge their files.
COPY pluginkit ./pluginkit
COPY relaykit ./relaykit
COPY tokenkit ./tokenkit
RUN go mod download
COPY . .
RUN go build -trimpath -ldflags "-s -w" -o /out/eva-gateway .

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /out/eva-gateway /usr/local/bin/eva-gateway
ENV TZ=Asia/Shanghai SQLITE_PATH=/data/eva-gateway.db
VOLUME ["/data"]
EXPOSE 3000
ENTRYPOINT ["eva-gateway"]
