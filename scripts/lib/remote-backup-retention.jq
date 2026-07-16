def set_epoch:
  sub("^(scheduled_|predeploy_)"; "")
  | strptime("%Y%m%d_%H%M%S")
  | mktime;

(split("\n") | map(select(length > 0))) as $paths
| [
    $paths[] as $database_path
    | select($database_path | test("^db/db_(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}\\.dump(\\.gpg)?$"))
    | ($database_path | capture("^db/db_(?<id>(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6})\\.dump(?<gpg>\\.gpg)?$")) as $match
    | ("uploads/uploads_" + $match.id + ".tar.gz" + ($match.gpg // "")) as $uploads_path
    | select(($paths | index($uploads_path)) != null)
    | select(($match.id | set_epoch) <= $cutoff)
    | $database_path, $uploads_path
  ]
| unique[]
