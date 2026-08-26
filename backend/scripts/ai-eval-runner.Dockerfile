FROM node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8

ARG NERYTH_AI_EVAL_SOURCE_SHA
ARG NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256
ARG NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256

LABEL com.neryth.ai-eval.runner="v1" \
      com.neryth.ai-eval.platform="linux/arm64" \
      com.neryth.ai-eval.base-image="node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8" \
      com.neryth.ai-eval.source-sha="${NERYTH_AI_EVAL_SOURCE_SHA}" \
      com.neryth.ai-eval.package-lock-sha256="${NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256}" \
      com.neryth.ai-eval.source-manifest-sha256="${NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256}"

ADD --checksum=sha256:adf2de85143fefceaf3ddca14afecfcd60ffb472ea821c7f31205f2fd648abde https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/ca-certificates-20260413-r0.apk /tmp/neryth-apks/ca-certificates.apk
ADD --checksum=sha256:a32594a90a2667703eec3e11162c2945d4cd89c9aff7bb556240bfd9be5cd6b2 https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/ca-certificates-bundle-20260413-r0.apk /tmp/neryth-apks/ca-certificates-bundle.apk
ADD --checksum=sha256:8bbd804ffb897d88abb6b10d7d5fd479aadd6f85f2735242fdbb45a687587ca2 https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/libcrypto3-3.3.7-r0.apk /tmp/neryth-apks/libcrypto3.apk
ADD --checksum=sha256:1c4cc0696d60a7b2bb5f71a296c6ecb3a2927b5057acecdfb2395cca873b5e62 https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/libssl3-3.3.7-r0.apk /tmp/neryth-apks/libssl3.apk
ADD --checksum=sha256:0ea9dbe9c446eb6433745bc3866845524509c7932cd06dd81682394a74dc9199 https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/openssl-3.3.7-r0.apk /tmp/neryth-apks/openssl.apk
ADD --checksum=sha256:b6045a7332f3a915627492eceed314a9592a56742234804fecc28de15943142e https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/openssh-keygen-9.9_p2-r0.apk /tmp/neryth-apks/openssh-keygen.apk

ADD --checksum=sha256:cddac785027f0cd45725c5eadc9e1d097a5be138a485db7875ed1c38965f2c1e https://binaries.prisma.sh/all_commits/605197351a3c8bdd595af2d2a9bc3025bca48ea2/linux-musl-arm64-openssl-3.0.x/libquery_engine.so.node.gz /tmp/neryth-prisma-engines/libquery_engine.so.node.gz
ADD --checksum=sha256:7d4c321b6d919e360ca05acd20dd99c7a95da11e9d9d3871e30725162f2b58d1 https://binaries.prisma.sh/all_commits/605197351a3c8bdd595af2d2a9bc3025bca48ea2/linux-musl-arm64-openssl-3.0.x/schema-engine.gz /tmp/neryth-prisma-engines/schema-engine.gz

RUN apk add --no-network --allow-untrusted /tmp/neryth-apks/*.apk \
    && rm -f /tmp/neryth-apks/*.apk \
    && apk info --installed --verbose | LC_ALL=C sort > /opt/neryth-apk-installed.txt

RUN --network=none set -eu; \
    mkdir -p /opt/neryth-prisma-engines; \
    gzip -dc /tmp/neryth-prisma-engines/libquery_engine.so.node.gz > /opt/neryth-prisma-engines/libquery_engine.so.node; \
    gzip -dc /tmp/neryth-prisma-engines/schema-engine.gz > /opt/neryth-prisma-engines/schema-engine; \
    echo '8d79d655cc9bb821bb6a889152fca44ac1fb347c0eb4cfc1e7065a2c0a2cd0db  /opt/neryth-prisma-engines/libquery_engine.so.node' | sha256sum -c -; \
    echo '64e919c30f23e0a280064f38216b19b97ded94f04c1a9f87500f284166d2d325  /opt/neryth-prisma-engines/schema-engine' | sha256sum -c -; \
    test "$(wc -c < /opt/neryth-prisma-engines/libquery_engine.so.node)" -eq 14239560; \
    test "$(wc -c < /opt/neryth-prisma-engines/schema-engine)" -eq 18106056; \
    chmod 0555 /opt/neryth-prisma-engines/libquery_engine.so.node /opt/neryth-prisma-engines/schema-engine; \
    rm -f /tmp/neryth-prisma-engines/libquery_engine.so.node.gz /tmp/neryth-prisma-engines/schema-engine.gz

WORKDIR /workspace
COPY shared/package*.json ./shared/
WORKDIR /workspace/shared
RUN npm ci --ignore-scripts

WORKDIR /workspace
COPY shared/ ./shared/
RUN npm --prefix shared run build

COPY backend/package*.json ./backend/
WORKDIR /workspace/backend
RUN npm ci --ignore-scripts

WORKDIR /workspace
COPY backend/ ./backend/
RUN --network=none set -eu; \
    cp /opt/neryth-prisma-engines/libquery_engine.so.node /workspace/backend/node_modules/@prisma/engines/libquery_engine-linux-musl-arm64-openssl-3.0.x.so.node; \
    cp /opt/neryth-prisma-engines/schema-engine /workspace/backend/node_modules/@prisma/engines/schema-engine-linux-musl-arm64-openssl-3.0.x; \
    chmod 0555 /workspace/backend/node_modules/@prisma/engines/libquery_engine-linux-musl-arm64-openssl-3.0.x.so.node /workspace/backend/node_modules/@prisma/engines/schema-engine-linux-musl-arm64-openssl-3.0.x; \
    PRISMA_QUERY_ENGINE_LIBRARY=/opt/neryth-prisma-engines/libquery_engine.so.node \
    PRISMA_SCHEMA_ENGINE_BINARY=/opt/neryth-prisma-engines/schema-engine \
    npm --prefix backend run db:generate; \
    cp /opt/neryth-prisma-engines/libquery_engine.so.node /workspace/backend/node_modules/.prisma/client/libquery_engine-linux-musl-arm64-openssl-3.0.x.so.node; \
    chmod 0555 /workspace/backend/node_modules/.prisma/client/libquery_engine-linux-musl-arm64-openssl-3.0.x.so.node; \
    echo '8d79d655cc9bb821bb6a889152fca44ac1fb347c0eb4cfc1e7065a2c0a2cd0db  /workspace/backend/node_modules/.prisma/client/libquery_engine-linux-musl-arm64-openssl-3.0.x.so.node' | sha256sum -c -; \
    echo '64e919c30f23e0a280064f38216b19b97ded94f04c1a9f87500f284166d2d325  /workspace/backend/node_modules/@prisma/engines/schema-engine-linux-musl-arm64-openssl-3.0.x' | sha256sum -c -

RUN mkdir -p /opt/neryth/ai-eval-evidence \
    && npm --prefix backend ls --all --json > /opt/neryth/ai-eval-evidence/dependency-inventory.json \
    && npm --prefix backend sbom --sbom-format=cyclonedx > /opt/neryth/ai-eval-evidence/sbom.cdx.json \
    && cp /opt/neryth-apk-installed.txt /opt/neryth/ai-eval-evidence/apk-installed.txt \
    && NERYTH_AI_EVAL_SOURCE_SHA="${NERYTH_AI_EVAL_SOURCE_SHA}" \
       NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256="${NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256}" \
       NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256="${NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256}" \
       node backend/scripts/ai-eval-runner-entrypoint.cjs --write-build-receipt \
    && chmod -R u=rwX,go=rX /workspace /opt/neryth/ai-eval-evidence

WORKDIR /workspace/backend
ENTRYPOINT ["node", "scripts/ai-eval-runner-entrypoint.cjs"]
