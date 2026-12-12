# Tap, the switchboard and the web app, in one small static image.
#
#   docker build -t tapd pocs/tap
#   docker run -p 8080:8080 tapd                          # in-memory, http://localhost:8080
#   docker run -p 8080:8080 -e DATABASE_URL=... tapd      # several instances sharing Postgres

FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/tapd ./backend/cmd/tapd

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/tapd /tapd
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/tapd"]
