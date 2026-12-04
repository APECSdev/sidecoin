# apps/fusion-coord/Dockerfile
#
# The eCashFusion coordinator daemon — dockerized per the owner's
# deployment target (decentralized infra: Akash / Flux Cloud when the
# wire tranche lands; ordinary VPS/docker hosting meanwhile).
#
# Multi-stage: the binary is compiled statically against musl inside
# the builder, then copied into a minimal alpine runtime. The daemon is
# LIVENESS-ONLY, never custody — a container is disposable by design.
#
#   docker build -t fusion-coord:v0.1 .
#   docker run --rm fusion-coord:v0.1 demo      # synthetic round demo
#   docker run --rm fusion-coord:v0.1 keygen    # generate a pinned-key identity

FROM rust:1-alpine AS builder
RUN apk add --no-cache musl-dev
WORKDIR /crate
# Dependencies first for layer caching.
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --bin fusion-coord
# Re-run with tests' dependencies excluded — keep the image lean.

FROM alpine:3.20
COPY --from=builder /crate/target/release/fusion-coord /usr/local/bin/fusion-coord
ENTRYPOINT ["fusion-coord"]
CMD ["demo"]
