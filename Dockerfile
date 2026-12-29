# syntax=docker/dockerfile:1
FROM rust:1.98-slim AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo "fn main(){}" >src/main.rs
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/app/target cargo build --locked --bin fb-marketplace
COPY src src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/app/target touch src/main.rs && cargo build --locked --bin fb-marketplace && cp target/debug/fb-marketplace /server
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick libheif-plugin-libde265 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /server /app/server
COPY web/ web/
EXPOSE 8080
ENTRYPOINT ["/app/server"]
