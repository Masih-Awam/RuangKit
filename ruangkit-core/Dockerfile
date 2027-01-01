# Build a static Linux binary for a minimal distroless runtime with no libc,
# OpenSSL or compiler runtime packages. Release assets use the same static
# musl target; the Docker build keeps native amd64 and arm64 support.
# Image digests are pinned; update tags and digests through a reviewed change.
ARG RUST_IMAGE=rust:1.101.0-slim-trixie@sha256:80ef3a39857119e38e07dec5b547e64e0834a0454a94786fd3b4addf82d18f97
ARG CC_IMAGE=gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
ARG MOSQUITTO_IMAGE=eclipse-mosquitto:2.1.4-alpine@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4
ARG ZIGBEE2MQTT_IMAGE=koenkk/zigbee2mqtt:2.14.4@sha256:c8148d9f81561af71078b4d74515911748366c32ca6e8a722923b6d2e53ec76a
ARG NODE_IMAGE=node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

FROM ${RUST_IMAGE} AS builder
ARG TARGETARCH=amd64
WORKDIR /src
RUN apt-get update \
  && apt-get -y upgrade \
  && apt-get install -y --no-install-recommends build-essential ca-certificates cmake musl-tools \
  && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY vendor/rumqttc ./vendor/rumqttc
COPY crates ./crates
COPY src ./src
COPY test/contract ./test/contract
ARG CORE_SIGNING_PUBLIC_KEY=""
RUN set -eux; \
  case "${TARGETARCH}" in \
    amd64) target="x86_64-unknown-linux-musl" ;; \
    arm64) target="aarch64-unknown-linux-musl" ;; \
    *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
  esac; \
  rustup target add "${target}"; \
  target_upper="$(printf '%s' "${target}" | tr 'a-z-' 'A-Z_')"; \
  target_env="$(printf '%s' "${target}" | tr '-' '_')"; \
  export "CC_${target_env}=musl-gcc"; \
  export "CARGO_TARGET_${target_upper}_LINKER=musl-gcc"; \
  CORE_SIGNING_PUBLIC_KEY="${CORE_SIGNING_PUBLIC_KEY}" \
    cargo build --locked --release --target "${target}" --bin ruangkit-core; \
  mkdir -m 0700 -p /out/data; \
  cp "target/${target}/release/ruangkit-core" /out/ruangkit-core; \
  chown 65532:65532 /out/data /out/ruangkit-core

# Compose builds this target locally from the same immutable Mosquitto base.
# Upgrade Alpine packages so shipped OS libraries include security fixes, and
# give the unprivileged Mosquitto account ownership of the data directory.
FROM ${MOSQUITTO_IMAGE} AS mosquitto
USER root
RUN apk upgrade --no-cache \
  && mkdir -p /mosquitto/data \
  && chown 1883:1883 /mosquitto/data
USER 1883:1883

# Fetch the patched ws release outside the runtime image for Zigbee2MQTT.
FROM ${NODE_IMAGE} AS ws-package
WORKDIR /tmp
RUN npm pack ws@8.23.4 --silent \
  && test -f ws-8.23.4.tgz \
  && tar -xzf ws-8.23.4.tgz

# Compose also builds Zigbee2MQTT locally from the immutable upstream image.
# Upgrade Alpine packages and replace the bundled ws 8.23.0 with the patched
# 8.23.4 release allowed by the upstream package.json range.
FROM ${ZIGBEE2MQTT_IMAGE} AS zigbee2mqtt
USER root
RUN apk upgrade --no-cache \
  && rm -rf /app/node_modules/.pnpm/ws@8.23.0 \
  && mkdir -p /app/node_modules/.pnpm/ws@8.23.4/node_modules/ws \
  && ln -sfn .pnpm/ws@8.23.4/node_modules/ws /app/node_modules/ws \
  && chown -R 1000:1000 /app/node_modules/.pnpm/ws@8.23.4
COPY --from=ws-package --chown=1000:1000 /tmp/package/ /app/node_modules/.pnpm/ws@8.23.4/node_modules/ws/
USER 1000:1000

# Keep the RuangKit Core image as the final/default Docker build target.
FROM ${CC_IMAGE} AS runtime
WORKDIR /app
COPY --from=builder --chown=65532:65532 /out/ruangkit-core /app/ruangkit-core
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
