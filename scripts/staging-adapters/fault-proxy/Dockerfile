FROM node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8
ARG NERYTH_FAULT_PROXY_SOURCE_SHA256
RUN test -n "$NERYTH_FAULT_PROXY_SOURCE_SHA256" \
  && addgroup -S -g 10001 neryth \
  && adduser -S -D -H -u 10001 -G neryth neryth \
  && mkdir -p /opt/neryth /run/neryth-fault-proxy \
  && chown -R 10001:10001 /run/neryth-fault-proxy
COPY --chmod=0555 fault-proxy.cjs /opt/neryth/fault-proxy.cjs
RUN ln -s /opt/neryth/fault-proxy.cjs /neryth-faultctl
ENV NERYTH_FAULT_PROXY_SOURCE_SHA256=$NERYTH_FAULT_PROXY_SOURCE_SHA256
USER 10001:10001
ENTRYPOINT ["node","/opt/neryth/fault-proxy.cjs"]
