#!/bin/bash
# Build and atomically install the root-owned, dependency-closed owner-Mac
# recovery toolchain used to verify encrypted production backups.

set -Eeuo pipefail
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
    DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DYLD_FRAMEWORK_PATH
PATH=/opt/neryth/bin:/usr/bin:/bin
export PATH

refuse() {
    echo "❌ $*" >&2
    exit 1
}

if [ "$#" -ne 2 ] || [ "$1" != --expected-sha ] \
    || [[ ! "$2" =~ ^[0-9a-f]{40}$ ]]; then
    echo "Usage: install-owner-mac-recovery-toolchain.sh --expected-sha <full-40-hex-sha>" >&2
    exit 2
fi
EXPECTED_SHA=$2

[ "$(/usr/bin/uname -s)" = Darwin ] || refuse "Owner-Mac recovery installation requires macOS."
[ "$(/usr/bin/uname -m)" = arm64 ] || refuse "Owner-Mac recovery installation requires arm64."
[ "$(/usr/bin/id -u)" -ne 0 ] || refuse "Run this installer as the owner user; it invokes sudo only for publication."
[[ "$HOME" =~ ^/Users/[A-Za-z0-9._-]+$ ]] || refuse "Owner HOME is outside the fixed macOS contract."

case "$0" in
    /*) INSTALLER_PATH=$0 ;;
    *) INSTALLER_PATH="$(/bin/pwd -P)/$0" ;;
esac
SCRIPT_DIR=$(/usr/bin/dirname "$INSTALLER_PATH")
SCRIPT_DIR=$(unset CDPATH; cd -- "$SCRIPT_DIR" && /bin/pwd -P)
SOURCE_ROOT=$(unset CDPATH; cd -- "${SCRIPT_DIR}/.." && /bin/pwd -P)
ROOT_HELPER="${SCRIPT_DIR}/owner-mac-recovery-toolchain.cjs"
CONTRACT="${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs"
FIXED_NODE=/opt/neryth/bin/node
FIXED_GIT=/opt/neryth/bin/git
FINAL_ROOT=/opt/neryth/owner-mac-recovery/toolchains/v1

for authority in "$FIXED_NODE" "$FIXED_GIT"; do
    [ -f "$authority" ] && [ ! -L "$authority" ] \
        && [ "$(/usr/bin/stat -f '%u' "$authority")" = 0 ] \
        && [ "$(/usr/bin/stat -f '%Lp' "$authority")" = 555 ] \
        && [ "$(/usr/bin/stat -f '%l' "$authority")" = 1 ] \
        || refuse "Fixed root-owned authority is missing or unsafe: ${authority}"
done
for source_file in "$INSTALLER_PATH" "$ROOT_HELPER" "$CONTRACT"; do
    [ -f "$source_file" ] && [ ! -L "$source_file" ] \
        && [ "$(/usr/bin/stat -f '%u' "$source_file")" = "$(/usr/bin/id -u)" ] \
        && [ "$(/usr/bin/stat -f '%l' "$source_file")" = 1 ] \
        || refuse "Installer source is missing or unsafe: ${source_file}"
done

[ "$($FIXED_GIT -C "$SOURCE_ROOT" rev-parse HEAD)" = "$EXPECTED_SHA" ] \
    || refuse "Source checkout HEAD differs from the approved SHA."
[ -z "$($FIXED_GIT -C "$SOURCE_ROOT" status --porcelain=v1 --untracked-files=all)" ] \
    || refuse "Source checkout must be clean before root commissioning."

OWNER_UID=$(/usr/bin/id -u)
OWNER_GID=$(/usr/bin/id -g)

attest_installed_runtime() {
    local recovery_gnupg_home agent_config expected_agent_config
    recovery_gnupg_home="${HOME}/Library/Application Support/NerythBackupRecovery/gnupg"
    [ -d "$recovery_gnupg_home" ] && [ ! -L "$recovery_gnupg_home" ] \
        && [ "$(/usr/bin/stat -f '%u' "$recovery_gnupg_home")" = "$OWNER_UID" ] \
        && [ "$(/usr/bin/stat -f '%Lp' "$recovery_gnupg_home")" = 700 ] \
        || refuse "Dedicated recovery GPG keyring is missing or unsafe."
    agent_config="${recovery_gnupg_home}/gpg-agent.conf"
    expected_agent_config="pinentry-program ${FINAL_ROOT}/bin/pinentry-tty"
    if [ -e "$agent_config" ] || [ -L "$agent_config" ]; then
        [ -f "$agent_config" ] && [ ! -L "$agent_config" ] \
            && [ "$(/usr/bin/stat -f '%u' "$agent_config")" = "$OWNER_UID" ] \
            && [ "$(/usr/bin/stat -f '%Lp' "$agent_config")" = 600 ] \
            && [ "$(/usr/bin/stat -f '%l' "$agent_config")" = 1 ] \
            && [ "$(/usr/bin/tr -d '\n' < "$agent_config")" = "$expected_agent_config" ] \
            || refuse "Existing recovery GPG agent configuration differs or is unsafe."
    else
        ( set -C; /usr/bin/printf '%s\n' "$expected_agent_config" > "$agent_config" ) \
            || refuse "Recovery GPG agent configuration appeared concurrently."
        /bin/chmod 600 "$agent_config"
    fi

    "${FINAL_ROOT}/bin/gpgconf" --homedir "$recovery_gnupg_home" --kill gpg-agent \
        >/dev/null 2>&1 || true
    "${FINAL_ROOT}/bin/gpg-agent" --homedir "$recovery_gnupg_home" --daemon \
        >/dev/null 2>&1
    "${FINAL_ROOT}/bin/node" -e \
        'const c=require(process.argv[1]);c.verifyTrustedRecoveryTool("node");c.verifyTrustedGpgAgentRuntime();' \
        "$CONTRACT"
}

EXISTING_RESULT=$(/usr/bin/sudo "$FIXED_NODE" "$ROOT_HELPER" verify-installed \
    --expected-sha "$EXPECTED_SHA" --owner-gid "$OWNER_GID" --owner-uid "$OWNER_UID" \
    --source-root "$SOURCE_ROOT")
"$FIXED_NODE" -e '
const value=JSON.parse(process.argv[1]);
const keys=Object.keys(value).sort().join(",");
const validAbsent=value.installed===false&&keys==="installed";
const validPresent=value.installed===true&&keys==="authoritySha256,installed"
  &&/^[0-9a-f]{64}$/.test(value.authoritySha256);
if(!validAbsent&&!validPresent)process.exit(1);
' "$EXISTING_RESULT" || refuse "Installed recovery probe returned an invalid result."
if [ "$EXISTING_RESULT" != '{"installed":false}' ]; then
    /usr/bin/printf '%s\n' "$EXISTING_RESULT"
    attest_installed_runtime
    echo "✅ Root-owned owner-Mac recovery toolchain reused and runtime-attested."
    exit 0
fi

WORK_ROOT=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/neryth-owner-recovery.XXXXXX")
[[ "$WORK_ROOT" == "${TMPDIR:-/tmp}"/neryth-owner-recovery.* ]] \
    || refuse "Temporary recovery build root is outside the fixed contract."
/bin/chmod 700 "$WORK_ROOT"

cleanup() {
    case "$WORK_ROOT" in
        "${TMPDIR:-/tmp}"/neryth-owner-recovery.*)
            /bin/chmod -R u+rwX "$WORK_ROOT" 2>/dev/null || true
            /bin/rm -rf -- "$WORK_ROOT"
            ;;
        *) echo "❌ Refusing unsafe recovery build cleanup path." >&2 ;;
    esac
}
trap cleanup EXIT INT TERM HUP

sha256_file() {
    /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}'
}

fetch_exact() {
    local name=$1 url=$2 expected=$3
    local target="${WORK_ROOT}/${name}"
    /usr/bin/curl -fsSL --proto '=https' --tlsv1.2 \
        --connect-timeout 20 --max-time 240 "$url" -o "$target"
    [ "$(sha256_file "$target")" = "$expected" ] \
        || refuse "Source checksum mismatch: ${name}"
}

echo "📦 Fetching hash-pinned recovery sources..."
fetch_exact node-v22.13.1-darwin-arm64.tar.gz \
    https://nodejs.org/dist/v22.13.1/node-v22.13.1-darwin-arm64.tar.gz \
    97483ff4361d239a56d038c6335767a56a291e78c10f07446f463f05d9d19b89
fetch_exact postgresql-16.15.tar.bz2 \
    https://ftp.postgresql.org/pub/source/v16.15/postgresql-16.15.tar.bz2 \
    c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed
fetch_exact gnupg-2.5.21.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/gnupg/gnupg-2.5.21.tar.bz2 \
    e3af2c8caa46a66a9329fa7c6880af260451914d819595beabc2c26597b31352
fetch_exact pinentry-1.3.1.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/pinentry/pinentry-1.3.1.tar.bz2 \
    bc72ee27c7239007ab1896c3c2fae53b076e2c9bd2483dc2769a16902bce8c04
fetch_exact libgpg-error-1.61.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/libgpg-error/libgpg-error-1.61.tar.bz2 \
    7a85413f2bc354f4f8aa832b718af122e48965e9e0eb9012ee659c13c6385c93
fetch_exact libgcrypt-1.12.2.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/libgcrypt/libgcrypt-1.12.2.tar.bz2 \
    7ce33c2492221a0436f96a8500215e9f3e3dcb5fd26a757cd415e7a843babd5e
fetch_exact libassuan-3.0.2.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/libassuan/libassuan-3.0.2.tar.bz2 \
    d2931cdad266e633510f9970e1a2f346055e351bb19f9b78912475b8074c36f6
fetch_exact npth-1.8.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/npth/npth-1.8.tar.bz2 \
    8bd24b4f23a3065d6e5b26e98aba9ce783ea4fd781069c1b35d149694e90ca3e
fetch_exact libksba-1.6.7.tar.bz2 \
    https://gnupg.org/ftp/gcrypt/libksba/libksba-1.6.7.tar.bz2 \
    cf72510b8ebb4eb6693eef765749d83677a03c79291a311040a5bfd79baab763

DEPENDENCY_PREFIX="${WORK_ROOT}/static-prefix"
/bin/mkdir "$DEPENDENCY_PREFIX"

build_static_dependency() {
    local name=$1 archive=$2
    shift 2
    local source="${WORK_ROOT}/${name}-src"
    /bin/mkdir "$source"
    /usr/bin/tar -xjf "${WORK_ROOT}/${archive}" -C "$source" --strip-components=1
    (
        cd "$source"
        PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
            ./configure --prefix="$DEPENDENCY_PREFIX" --disable-shared --enable-static "$@" \
            > "${WORK_ROOT}/${name}-configure.log"
        PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
            /usr/bin/make -j4 > "${WORK_ROOT}/${name}-make.log"
        PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
            /usr/bin/make install > "${WORK_ROOT}/${name}-install.log"
    )
}

echo "🔨 Building static cryptographic dependency closure..."
build_static_dependency libgpg-error libgpg-error-1.61.tar.bz2 --disable-nls
build_static_dependency libgcrypt libgcrypt-1.12.2.tar.bz2 \
    --with-libgpg-error-prefix="$DEPENDENCY_PREFIX" --disable-doc
build_static_dependency libassuan libassuan-3.0.2.tar.bz2 \
    --with-libgpg-error-prefix="$DEPENDENCY_PREFIX" --disable-doc
build_static_dependency npth npth-1.8.tar.bz2
build_static_dependency libksba libksba-1.6.7.tar.bz2 \
    --with-libgpg-error-prefix="$DEPENDENCY_PREFIX"

GPG_SOURCE="${WORK_ROOT}/gnupg-src"
GPG_STAGE="${WORK_ROOT}/gnupg-stage"
/bin/mkdir "$GPG_SOURCE" "$GPG_STAGE"
/usr/bin/tar -xjf "${WORK_ROOT}/gnupg-2.5.21.tar.bz2" \
    -C "$GPG_SOURCE" --strip-components=1
(
    cd "$GPG_SOURCE"
    PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
        CPPFLAGS="-I${DEPENDENCY_PREFIX}/include" \
        LDFLAGS="-L${DEPENDENCY_PREFIX}/lib -Wl,-headerpad_max_install_names" \
        PKG_CONFIG_PATH="${DEPENDENCY_PREFIX}/lib/pkgconfig" \
        ./configure --prefix="$FINAL_ROOT" --disable-nls --disable-ldap --disable-sqlite \
            --disable-scdaemon --disable-dirmngr --disable-keyboxd --disable-ccid-driver \
            --disable-gpgsm --disable-doc --disable-gpgtar --without-readline \
            --without-libintl-prefix --with-libgpg-error-prefix="$DEPENDENCY_PREFIX" \
            --with-libgcrypt-prefix="$DEPENDENCY_PREFIX" \
            --with-libassuan-prefix="$DEPENDENCY_PREFIX" \
            --with-libksba-prefix="$DEPENDENCY_PREFIX" \
            --with-npth-prefix="$DEPENDENCY_PREFIX" \
            > "${WORK_ROOT}/gnupg-configure.log"
    PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
        /usr/bin/make -j4 > "${WORK_ROOT}/gnupg-make.log"
    PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
        /usr/bin/make DESTDIR="$GPG_STAGE" install > "${WORK_ROOT}/gnupg-install.log"
)

PINENTRY_SOURCE="${WORK_ROOT}/pinentry-src"
PINENTRY_STAGE="${WORK_ROOT}/pinentry-stage"
/bin/mkdir "$PINENTRY_SOURCE" "$PINENTRY_STAGE"
/usr/bin/tar -xjf "${WORK_ROOT}/pinentry-1.3.1.tar.bz2" \
    -C "$PINENTRY_SOURCE" --strip-components=1
(
    cd "$PINENTRY_SOURCE"
    PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
        CPPFLAGS="-I${DEPENDENCY_PREFIX}/include" \
        LDFLAGS="-L${DEPENDENCY_PREFIX}/lib -Wl,-headerpad_max_install_names" \
        PKG_CONFIG_PATH="${DEPENDENCY_PREFIX}/lib/pkgconfig" \
        ./configure --prefix="$FINAL_ROOT" --disable-pinentry-curses \
            --disable-fallback-curses --enable-pinentry-tty --disable-pinentry-emacs \
            --disable-pinentry-gtk2 --disable-pinentry-gnome3 --disable-pinentry-qt \
            --disable-pinentry-qt5 --disable-pinentry-qt4 --disable-pinentry-tqt \
            --disable-pinentry-fltk --with-libgpg-error-prefix="$DEPENDENCY_PREFIX" \
            --with-libassuan-prefix="$DEPENDENCY_PREFIX" \
            > "${WORK_ROOT}/pinentry-configure.log"
    PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
        /usr/bin/make -j4 > "${WORK_ROOT}/pinentry-make.log"
    PATH="${DEPENDENCY_PREFIX}/bin:/usr/bin:/bin" \
        /usr/bin/make DESTDIR="$PINENTRY_STAGE" install > "${WORK_ROOT}/pinentry-install.log"
)

POSTGRES_SOURCE="${WORK_ROOT}/postgres-src"
POSTGRES_STAGE="${WORK_ROOT}/postgres-stage"
/bin/mkdir "$POSTGRES_SOURCE" "$POSTGRES_STAGE"
/usr/bin/tar -xjf "${WORK_ROOT}/postgresql-16.15.tar.bz2" \
    -C "$POSTGRES_SOURCE" --strip-components=1
(
    cd "$POSTGRES_SOURCE"
    LDFLAGS='-Wl,-headerpad_max_install_names' \
        ./configure --prefix="$FINAL_ROOT" --without-icu --without-readline --without-zlib \
        > "${WORK_ROOT}/postgres-configure.log"
    /usr/bin/make -j4 > "${WORK_ROOT}/postgres-make.log"
    /usr/bin/make DESTDIR="$POSTGRES_STAGE" install > "${WORK_ROOT}/postgres-install.log"
)

NODE_STAGE="${WORK_ROOT}/node-stage"
/bin/mkdir "$NODE_STAGE"
/usr/bin/tar -xzf "${WORK_ROOT}/node-v22.13.1-darwin-arm64.tar.gz" \
    -C "$NODE_STAGE" --strip-components=1

BUNDLE_ROOT="${WORK_ROOT}/bundle${FINAL_ROOT}"
/bin/mkdir -p "${BUNDLE_ROOT}/bin" "${BUNDLE_ROOT}/lib"
/usr/bin/install -m 555 "${NODE_STAGE}/bin/node" "${BUNDLE_ROOT}/bin/node"
/usr/bin/install -m 555 "${POSTGRES_STAGE}${FINAL_ROOT}/bin/pg_restore" \
    "${BUNDLE_ROOT}/bin/pg_restore"
/usr/bin/install -m 555 "${POSTGRES_STAGE}${FINAL_ROOT}/lib/libpq.5.dylib" \
    "${BUNDLE_ROOT}/lib/libpq.5.dylib"
for name in gpg gpg-agent gpg-connect-agent gpgconf; do
    /usr/bin/install -m 555 "${GPG_STAGE}${FINAL_ROOT}/bin/${name}" \
        "${BUNDLE_ROOT}/bin/${name}"
done
/usr/bin/install -m 555 "${PINENTRY_STAGE}${FINAL_ROOT}/bin/pinentry-tty" \
    "${BUNDLE_ROOT}/bin/pinentry-tty"

while IFS= read -r runtime_file; do
    /usr/bin/codesign --force --sign - "$runtime_file" >/dev/null
    /bin/chmod 555 "$runtime_file"
    unsafe=$(/usr/bin/otool -L "$runtime_file" | /usr/bin/tail -n +2 \
        | /usr/bin/sed -E 's/^[[:space:]]*//; s/ \(compatibility version.*$//' \
        | /usr/bin/grep -Ev "^(/usr/lib/|/System/Library/|${FINAL_ROOT}/)" || true)
    [ -z "$unsafe" ] || refuse "Runtime dependency escaped the immutable closure."
done < <(/usr/bin/find "${BUNDLE_ROOT}/bin" "${BUNDLE_ROOT}/lib" -type f -print | /usr/bin/sort)

"$FIXED_NODE" "$ROOT_HELPER" build-authority \
    --bundle "$BUNDLE_ROOT" --output "${BUNDLE_ROOT}/recovery-tools.json" >/dev/null
/bin/chmod 444 "${BUNDLE_ROOT}/recovery-tools.json"
"$FIXED_NODE" -e \
    'const fs=require("node:fs");const c=require(process.argv[1]);const v=JSON.parse(fs.readFileSync(process.argv[2]));c.validateRecoveryToolAuthority(v);' \
    "$CONTRACT" "${BUNDLE_ROOT}/recovery-tools.json"

echo "🔐 Publishing the exact bundle under the root-owned authority..."
/usr/bin/sudo "$FIXED_NODE" "$ROOT_HELPER" install \
    --bundle "$BUNDLE_ROOT" --expected-sha "$EXPECTED_SHA" \
    --owner-gid "$OWNER_GID" --owner-uid "$OWNER_UID" --source-root "$SOURCE_ROOT"
attest_installed_runtime

echo "✅ Root-owned owner-Mac recovery toolchain installed and runtime-attested."
