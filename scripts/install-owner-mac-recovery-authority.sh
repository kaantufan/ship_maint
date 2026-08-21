#!/bin/sh
# Install the fixed owner-Mac public signer and shared backup lock authorities.

set -eu
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
    DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH

[ "$#" -eq 0 ] || {
    echo "Usage: install-owner-mac-recovery-authority.sh < owner-mac-key.pub" >&2
    exit 2
}
[ "$(/usr/bin/id -u)" -eq 0 ] || {
    echo "ERROR: Owner-Mac recovery authority installation requires root." >&2
    exit 1
}
[ "$(/usr/bin/uname -s)" = Linux ] || {
    echo "ERROR: Owner-Mac recovery server authority installs only on Linux." >&2
    exit 1
}

# The repository is only the delivery vehicle for this literal controller. The
# root process imports no repository code and treats stdin exclusively as data.
exec /usr/bin/env -i HOME=/root PATH=/usr/bin:/bin LANG=C LC_ALL=C \
    DEVELOPER_DIR=/Library/Developer/CommandLineTools \
    /usr/bin/python3 -I -S -c '
import base64
import binascii
import fcntl
import hashlib
import json
import os
import re
import stat
import struct
import subprocess
import sys

AUTHORITY_DIR = "/etc/neryth"
AUTHORITY_PATH = "/etc/neryth/owner-mac-recovery-allowed-signers"
BACKUP_LOCK_PATH = "/etc/neryth/owner-mac-recovery-backup.lock"
INSTALL_LOCK_PATH = "/etc/neryth/.owner-mac-recovery-authority.lock"
TRANSACTION_DIR = "/etc/neryth/.owner-mac-recovery-authority.installing"
INTENT_PATH = TRANSACTION_DIR + "/intent.json"
CANDIDATE_PATH = TRANSACTION_DIR + "/candidate"
IDENTITY = "neryth-owner-mac-backup"
NAMESPACE = "neryth-owner-mac-recovery-ack-v1"
REQUIRED_UID = 0
REQUIRED_GID = 0
MAX_KEY_BYTES = 16 * 1024
O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
if O_NOFOLLOW == 0:
    raise SystemExit("ERROR: O_NOFOLLOW is required")

def refuse(message):
    raise SystemExit("ERROR: " + message)

def fsync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)

def require_directory(directory, mode):
    value = os.lstat(directory)
    if not stat.S_ISDIR(value.st_mode) or stat.S_ISLNK(value.st_mode):
        refuse(directory + " must be a real directory")
    if value.st_uid != REQUIRED_UID or value.st_gid != REQUIRED_GID:
        refuse(directory + " ownership is unsafe")
    if stat.S_IMODE(value.st_mode) != mode:
        refuse(directory + " mode is unsafe")
    return value

def lstat_optional(file):
    try:
        return os.lstat(file)
    except FileNotFoundError:
        return None

def read_exact(file, mode, expected_bytes=None, allowed_links=(1,)):
    before = os.lstat(file)
    if not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode):
        refuse(file + " must be a regular non-symlink file")
    if before.st_uid != REQUIRED_UID or before.st_gid != REQUIRED_GID:
        refuse(file + " ownership is unsafe")
    if stat.S_IMODE(before.st_mode) != mode or before.st_nlink not in allowed_links:
        refuse(file + " mode or link count is unsafe")
    descriptor = os.open(file, os.O_RDONLY | O_NOFOLLOW)
    try:
        opened = os.fstat(descriptor)
        if (opened.st_dev, opened.st_ino, opened.st_nlink) != (before.st_dev, before.st_ino, before.st_nlink):
            refuse(file + " changed while opening")
        chunks = []
        total = 0
        while True:
            chunk = os.read(descriptor, min(65536, MAX_KEY_BYTES + 1 - total))
            if not chunk:
                break
            chunks.append(chunk)
            total += len(chunk)
            if total > MAX_KEY_BYTES:
                refuse(file + " exceeds the safe bound")
        after_read = os.fstat(descriptor)
        if (after_read.st_dev, after_read.st_ino, after_read.st_size, after_read.st_nlink,
            after_read.st_mtime_ns, after_read.st_ctime_ns) != (
            opened.st_dev, opened.st_ino, opened.st_size, opened.st_nlink,
            opened.st_mtime_ns, opened.st_ctime_ns):
            refuse(file + " changed while reading")
    finally:
        os.close(descriptor)
    after = os.lstat(file)
    if (after.st_dev, after.st_ino, after.st_size, after.st_nlink,
        after.st_mtime_ns, after.st_ctime_ns) != (
        before.st_dev, before.st_ino, before.st_size, before.st_nlink,
        before.st_mtime_ns, before.st_ctime_ns):
        refuse(file + " path changed after reading")
    data = b"".join(chunks)
    if expected_bytes is not None and data != expected_bytes:
        refuse(file + " bytes differ from the requested authority")
    return before, data

def canonical_json(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")

def write_exclusive(file, data, mode):
    old_umask = os.umask(0)
    try:
        descriptor = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | O_NOFOLLOW, mode)
    finally:
        os.umask(old_umask)
    try:
        os.fchown(descriptor, REQUIRED_UID, REQUIRED_GID)
        os.fchmod(descriptor, mode)
        offset = 0
        while offset < len(data):
            offset += os.write(descriptor, data[offset:])
        os.fsync(descriptor)
        value = os.fstat(descriptor)
        if not stat.S_ISREG(value.st_mode) or value.st_nlink != 1 or value.st_size != len(data):
            refuse(file + " publication staging is unsafe")
    finally:
        os.close(descriptor)

def parse_public_key(raw):
    if not raw or len(raw) > MAX_KEY_BYTES or b"\x00" in raw:
        refuse("public key is outside the safe bound")
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError:
        refuse("public key must be ASCII")
    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) != 1 or any(ord(character) < 32 and character not in "\t" for character in lines[0]):
        refuse("exactly one public key line is required")
    fields = lines[0].split()
    if len(fields) < 2 or fields[0] != "ssh-ed25519" or not re.fullmatch(r"[A-Za-z0-9+/]+={0,3}", fields[1]):
        refuse("public key must use Ed25519")
    try:
        decoded = base64.b64decode(fields[1], validate=True)
    except binascii.Error:
        refuse("public key base64 is invalid")
    if len(decoded) != 51 or struct.unpack(">I", decoded[:4])[0] != 11 \
            or decoded[4:15] != b"ssh-ed25519" \
            or struct.unpack(">I", decoded[15:19])[0] != 32:
        refuse("public key Ed25519 wire encoding is invalid")
    probe = AUTHORITY_DIR + "/.owner-mac-recovery-key-probe.%d" % os.getpid()
    write_exclusive(probe, ("ssh-ed25519 " + fields[1] + "\n").encode("ascii"), 0o600)
    try:
        result = subprocess.run(
            ["/usr/bin/ssh-keygen", "-l", "-E", "sha256", "-f", probe],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env={"HOME": "/root", "PATH": "/usr/bin:/bin"}, shell=False,
            check=False, timeout=15, text=True,
        )
        if result.returncode != 0 or not result.stdout.rstrip().endswith("(ED25519)"):
            refuse("fixed ssh-keygen rejected the Ed25519 public key")
    finally:
        os.unlink(probe)
        fsync_directory(AUTHORITY_DIR)
    return (IDENTITY + " namespaces=\"" + NAMESPACE + "\" ssh-ed25519 "
            + fields[1] + "\n").encode("ascii")

def create_or_validate_backup_lock():
    value = lstat_optional(BACKUP_LOCK_PATH)
    if value is None:
        write_exclusive(BACKUP_LOCK_PATH, b"", 0o444)
        fsync_directory(AUTHORITY_DIR)
    value, data = read_exact(BACKUP_LOCK_PATH, 0o444, b"", (1,))
    if value.st_size != 0 or data:
        refuse("shared backup lock authority must be empty")

def intent_for(candidate, requested):
    return {
        "candidate": "candidate", "dev": candidate.st_dev,
        "final": "owner-mac-recovery-allowed-signers", "gid": candidate.st_gid,
        "ino": candidate.st_ino, "mode": stat.S_IMODE(candidate.st_mode),
        "operation": "install-owner-mac-recovery-authority",
        "sha256": hashlib.sha256(requested).hexdigest(), "size": len(requested),
        "uid": candidate.st_uid, "version": 1,
    }

def validate_intent(requested):
    _, raw = read_exact(INTENT_PATH, 0o600, None, (1,))
    try:
        value = json.loads(raw.decode("utf-8"))
    except Exception:
        refuse("authority transaction intent is invalid JSON")
    if canonical_json(value) != raw:
        refuse("authority transaction intent is not canonical")
    expected_keys = {"candidate", "dev", "final", "gid", "ino", "mode", "operation",
                     "sha256", "size", "uid", "version"}
    if set(value) != expected_keys or value["version"] != 1 \
            or value["operation"] != "install-owner-mac-recovery-authority" \
            or value["candidate"] != "candidate" \
            or value["final"] != "owner-mac-recovery-allowed-signers" \
            or value["uid"] != REQUIRED_UID or value["gid"] != REQUIRED_GID \
            or value["mode"] != 0o644 or value["size"] != len(requested) \
            or value["sha256"] != hashlib.sha256(requested).hexdigest():
        refuse("authority transaction intent binding is invalid")
    return value

def clear_transaction():
    if lstat_optional(INTENT_PATH) is not None:
        os.unlink(INTENT_PATH)
        fsync_directory(TRANSACTION_DIR)
    if lstat_optional(CANDIDATE_PATH) is not None:
        refuse("authority transaction candidate remained at commit")
    os.rmdir(TRANSACTION_DIR)
    fsync_directory(AUTHORITY_DIR)

def reconcile_transaction(requested):
    require_directory(TRANSACTION_DIR, 0o700)
    candidate = lstat_optional(CANDIDATE_PATH)
    final = lstat_optional(AUTHORITY_PATH)
    intent = lstat_optional(INTENT_PATH)
    if intent is None:
        if candidate is None and final is not None:
            read_exact(AUTHORITY_PATH, 0o644, requested, (1,))
            os.rmdir(TRANSACTION_DIR)
            fsync_directory(AUTHORITY_DIR)
            return
        if candidate is not None and final is None:
            read_exact(CANDIDATE_PATH, 0o644, requested, (1,))
            os.unlink(CANDIDATE_PATH)
            fsync_directory(TRANSACTION_DIR)
            os.rmdir(TRANSACTION_DIR)
            fsync_directory(AUTHORITY_DIR)
            return
        refuse("authority transaction lacks a recoverable intent")
    binding = validate_intent(requested)
    if candidate is not None:
        candidate, _ = read_exact(CANDIDATE_PATH, 0o644, requested, (1, 2))
        if (candidate.st_dev, candidate.st_ino, candidate.st_uid, candidate.st_gid,
            stat.S_IMODE(candidate.st_mode), candidate.st_size) != (
            binding["dev"], binding["ino"], binding["uid"], binding["gid"],
            binding["mode"], binding["size"]):
            refuse("authority transaction candidate differs from intent")
    if final is None:
        if candidate is None or candidate.st_nlink != 1:
            refuse("authority transaction cannot resume missing final link")
        os.link(CANDIDATE_PATH, AUTHORITY_PATH, follow_symlinks=False)
        fsync_directory(AUTHORITY_DIR)
    final, _ = read_exact(AUTHORITY_PATH, 0o644, requested, (1, 2))
    if candidate is not None:
        candidate, _ = read_exact(CANDIDATE_PATH, 0o644, requested, (2,))
        if final.st_dev != candidate.st_dev or final.st_ino != candidate.st_ino \
                or final.st_nlink != 2 or candidate.st_nlink != 2:
            refuse("authority transaction hardlinks do not share the intended inode")
        os.unlink(CANDIDATE_PATH)
        fsync_directory(TRANSACTION_DIR)
        fsync_directory(AUTHORITY_DIR)
    final, _ = read_exact(AUTHORITY_PATH, 0o644, requested, (1,))
    if (final.st_dev, final.st_ino) != (binding["dev"], binding["ino"]):
        refuse("final authority inode differs from transaction intent")
    clear_transaction()

def reconcile_legacy_hardlink(requested):
    final, _ = read_exact(AUTHORITY_PATH, 0o644, requested, (2,))
    prefix = ".owner-mac-recovery-allowed-signers."
    matches = []
    for name in os.listdir(AUTHORITY_DIR):
        if name.startswith(prefix) and re.fullmatch(r"[A-Za-z0-9]{6}", name[len(prefix):]):
            matches.append(os.path.join(AUTHORITY_DIR, name))
    if len(matches) != 1:
        refuse("legacy authority hardlink residue is ambiguous")
    legacy, _ = read_exact(matches[0], 0o644, requested, (2,))
    if (legacy.st_dev, legacy.st_ino) != (final.st_dev, final.st_ino):
        refuse("legacy authority hardlink residue differs from final")
    os.unlink(matches[0])
    fsync_directory(AUTHORITY_DIR)
    read_exact(AUTHORITY_PATH, 0o644, requested, (1,))

if os.geteuid() != REQUIRED_UID:
    refuse("root execution is required")
require_directory(os.path.dirname(AUTHORITY_DIR), 0o755)
if lstat_optional(AUTHORITY_DIR) is None:
    os.mkdir(AUTHORITY_DIR, 0o755)
    os.chown(AUTHORITY_DIR, REQUIRED_UID, REQUIRED_GID)
    os.chmod(AUTHORITY_DIR, 0o755)
    fsync_directory(os.path.dirname(AUTHORITY_DIR))
require_directory(AUTHORITY_DIR, 0o755)

if lstat_optional(INSTALL_LOCK_PATH) is None:
    write_exclusive(INSTALL_LOCK_PATH, b"", 0o600)
    fsync_directory(AUTHORITY_DIR)
install_lock, _ = read_exact(INSTALL_LOCK_PATH, 0o600, b"", (1,))
lock_fd = os.open(INSTALL_LOCK_PATH, os.O_RDWR | O_NOFOLLOW)
try:
    opened_lock = os.fstat(lock_fd)
    if (opened_lock.st_dev, opened_lock.st_ino) != (install_lock.st_dev, install_lock.st_ino):
        refuse("installer lock path changed while opening")
    fcntl.flock(lock_fd, fcntl.LOCK_EX)
    raw_key = sys.stdin.buffer.read(MAX_KEY_BYTES + 1)
    requested = parse_public_key(raw_key)
    create_or_validate_backup_lock()
    if lstat_optional(TRANSACTION_DIR) is not None:
        reconcile_transaction(requested)
    final = lstat_optional(AUTHORITY_PATH)
    if final is not None:
        if final.st_nlink == 2:
            reconcile_legacy_hardlink(requested)
        else:
            read_exact(AUTHORITY_PATH, 0o644, requested, (1,))
        print("Exact owner-Mac recovery authorities are already installed.")
        raise SystemExit(0)
    os.mkdir(TRANSACTION_DIR, 0o700)
    os.chown(TRANSACTION_DIR, REQUIRED_UID, REQUIRED_GID)
    os.chmod(TRANSACTION_DIR, 0o700)
    fsync_directory(AUTHORITY_DIR)
    write_exclusive(CANDIDATE_PATH, requested, 0o644)
    fsync_directory(TRANSACTION_DIR)
    candidate, _ = read_exact(CANDIDATE_PATH, 0o644, requested, (1,))
    write_exclusive(INTENT_PATH, canonical_json(intent_for(candidate, requested)), 0o600)
    fsync_directory(TRANSACTION_DIR)
    fsync_directory(AUTHORITY_DIR)
    reconcile_transaction(requested)
    print("Owner-Mac Ed25519 recovery and shared backup lock authorities installed.")
finally:
    os.close(lock_fd)
'
