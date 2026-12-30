# Build an x86_64 GNU/Linux binary for a minimal distroless C/C++ runtime.
# Release assets remain static musl binaries; Docker uses glibc because this
# runtime image already contains exactly the ELF loader and libc the image needs.
# Image digests are pinned; update tags and digests through a reviewed change.
ARG RUST_IMAGE=rust:1.90.0-slim-bookworm@sha256:64232e656c058f4468e8d024e990acff04f0fd5a5c0a88a574dc37773d7325c9
ARG CC_IMAGE=gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
ARG MOSQUITTO_IMAGE=eclipse-mosquitto:2.0.22@sha256:81a6193ae693942a3231cd3ac52875b02b7e3a19da671b2fb4b55cc874c5b279

FROM ${RUST_IMAGE} AS builder
WORKDIR /src
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY vendor/rumqttc ./vendor/rumqttc
COPY crates ./crates
COPY src ./src
COPY test/contract ./test/contract
ARG CORE_SIGNING_PUBLIC_KEY=""
RUN CORE_SIGNING_PUBLIC_KEY="${CORE_SIGNING_PUBLIC_KEY}" \
  cargo build --locked --release --bin ruangkit-core
RUN mkdir -m 0700 -p /out/data \
  && chown 65532:65532 /out/data

# Compose builds this target locally from the same immutable Mosquitto base.
# The data directory starts owned by the unprivileged Mosquitto account so a
# named volume can be used without granting the service root or CAP_CHOWN.
FROM ${MOSQUITTO_IMAGE} AS mosquitto
USER root
RUN mkdir -p /mosquitto/data && chown 1883:1883 /mosquitto/data
USER 1883:1883

# Keep the RuangKit Core image as the final/default Docker build target.
FROM ${CC_IMAGE} AS runtime
WORKDIR /app
COPY --from=builder --chown=65532:65532 /src/target/release/ruangkit-core /app/ruangkit-core
COPY --from=builder --chown=65532:65532 /out/data /app/data
ENV PORT=8080
ENV CORE_BIND_HOST=0.0.0.0
ENV CORE_DB_PATH=/app/data/ruangkit-core.db
ENV RUANGKIT_ENV_PATH=/app/data/.env
VOLUME ["/app/data"]
EXPOSE 8080
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/app/ruangkit-core", "healthcheck"]
ENTRYPOINT ["/app/ruangkit-core"]
