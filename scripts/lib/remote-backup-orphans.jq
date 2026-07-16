def set_epoch:
  sub("^(scheduled_|predeploy_)"; "")
  | strptime("%Y%m%d_%H%M%S")
  | mktime;

(split("\n") | map(select(length > 0))) as $paths
| [
    $paths[] as $object_path
    | ($object_path
        | if test("^db/db_(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}\\.dump(\\.gpg)?$") then
            capture("^db/db_(?<id>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.dump(?<gpg>\\.gpg)?$") + {kind: "database"}
          elif test("^uploads/uploads_(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}\\.tar\\.gz(\\.gpg)?$") then
            capture("^uploads/uploads_(?<id>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.tar\\.gz(?<gpg>\\.gpg)?$") + {kind: "uploads"}
          else empty end) as $match
    | (if $match.kind == "database"
        then "uploads/uploads_" + $match.id + ".tar.gz" + ($match.gpg // "")
        else "db/db_" + $match.id + ".dump" + ($match.gpg // "")
      end) as $counterpart
    | select(($paths | index($counterpart)) == null)
    | select(($match.id | set_epoch) <= $cutoff)
    | $object_path
  ]
| unique[]
