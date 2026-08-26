#!/bin/bash

retrieve_tls_certificate_bounded() {
    local host="$1"
    local output_path="$2"
    local connect_timeout_seconds="$3"
    local kill_after_seconds="$4"

    [[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || return 2
    [[ "$connect_timeout_seconds" =~ ^[1-9][0-9]*$ ]] || return 2
    [[ "$kill_after_seconds" =~ ^[1-9][0-9]*$ ]] || return 2

    # The shared runner bounds and terminates the entire Bash process tree,
    # including both sides of the OpenSSL pipeline. The legacy kill-after
    # argument remains validated for caller compatibility; the runner uses a
    # stricter fixed two-second TERM-to-KILL grace.
    local library_dir
    local bounded_runner
    library_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    bounded_runner="${library_dir}/run-bounded-command.sh"
    [ -f "$bounded_runner" ] && [ ! -L "$bounded_runner" ] || return 1

    if bash "$bounded_runner" "$connect_timeout_seconds" \
        bash -o pipefail -c \
        'openssl s_client -servername "$1" -connect "${1}:443" </dev/null 2>/dev/null | openssl x509 -outform PEM > "$2" 2>/dev/null' \
        neryth-tls-probe "$host" "$output_path"; then
        [ -s "$output_path" ]
    else
        return 1
    fi
}
