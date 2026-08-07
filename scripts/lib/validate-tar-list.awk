BEGIN { count = 0 }
{
    count += 1
    path = $0
    # pg_basebackup emits this standard prefix for pg_wal/archive_status.
    # Normalize exactly one leading ./ without accepting any other dot segment.
    sub(/^\.\//, "", path)
    if (path == "" || path ~ /^\// || path ~ /\/\//) exit 1
    parts = split(path, segment, "/")
    for (i = 1; i <= parts; i += 1) {
        if (segment[i] == ".." || segment[i] == ".") exit 1
    }
}
END { if (count == 0) exit 1 }
