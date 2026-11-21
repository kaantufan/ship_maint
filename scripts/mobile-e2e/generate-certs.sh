#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: generate-certs.sh <run-root> <hostname.local>" >&2
  exit 64
fi

run_root="$1"
hostname="$2"
if [[ ! "$run_root" = /private/tmp/neryth-mobile-e2e.* && ! "$run_root" = /tmp/neryth-mobile-e2e.* ]]; then
  echo "refusing certificate output outside a mobile E2E run root" >&2
  exit 65
fi
run_root_mode="$(stat -c '%a' "$run_root" 2>/dev/null || true)"
if [[ -z "$run_root_mode" ]]; then
  run_root_mode="$(stat -f '%Lp' "$run_root" 2>/dev/null || true)"
fi
if [[ -L "$run_root" || ! -d "$run_root" || "$run_root_mode" != 700 ]]; then
  echo "mobile E2E run root must be a non-symlink 0700 directory" >&2
  exit 65
fi
if [[ ! "$hostname" =~ ^[A-Za-z0-9-]+\.local$ ]]; then
  echo "hostname must be an explicit .local name" >&2
  exit 65
fi

tls_dir="$run_root/tls"
mkdir -m 700 "$tls_dir"
umask 077
openssl genrsa -out "$tls_dir/ca.key.pem" 3072 >/dev/null 2>&1
openssl req -x509 -new -sha256 -days 1 -key "$tls_dir/ca.key.pem" \
  -subj "/CN=Neryth Mobile Disposable E2E CA" \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -out "$tls_dir/ca.cert.pem"
openssl genrsa -out "$tls_dir/leaf.key.pem" 2048 >/dev/null 2>&1
openssl req -new -sha256 -key "$tls_dir/leaf.key.pem" -subj "/CN=$hostname" -out "$tls_dir/leaf.csr.pem"
openssl x509 -req -sha256 -days 1 -in "$tls_dir/leaf.csr.pem" \
  -CA "$tls_dir/ca.cert.pem" -CAkey "$tls_dir/ca.key.pem" \
  -CAserial "$tls_dir/ca.srl" -CAcreateserial \
  -extfile <(printf 'subjectAltName=DNS:%s,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n' "$hostname") \
  -out "$tls_dir/leaf.cert.pem" >/dev/null 2>&1
chmod 600 "$tls_dir"/*
openssl verify -CAfile "$tls_dir/ca.cert.pem" "$tls_dir/leaf.cert.pem" >/dev/null
openssl x509 -in "$tls_dir/ca.cert.pem" -text -noout | grep -F 'CA:TRUE' >/dev/null
openssl x509 -in "$tls_dir/leaf.cert.pem" -text -noout | grep -F "DNS:$hostname" >/dev/null
openssl x509 -in "$tls_dir/leaf.cert.pem" -text -noout | grep -F 'IP Address:127.0.0.1' >/dev/null
printf '%s\n' "$tls_dir/ca.cert.pem" "$tls_dir/leaf.cert.pem" "$tls_dir/leaf.key.pem"
