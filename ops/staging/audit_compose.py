#!/usr/bin/env python3
"""Audit the rendered staging compose model (docker compose config --format json on stdin).

argv[1] = clone directory, argv[2] = file with one live resource per line: "<kind> <name>" (kind: container|volume|network|image).
Prints only findings (never the rendered config: it contains secrets). Exit 0 = clean, 1 = violations.
"""
import json
import sys

clone = sys.argv[1].rstrip("/")
live = set()
for line in open(sys.argv[2], encoding="utf-8"):
    parts = line.split()
    if len(parts) == 2:
        live.add((parts[0], parts[1]))
cfg = json.load(sys.stdin)
bad = []
ok = []

if cfg.get("name") != "neryth-staging":
    bad.append("project name is %r, expected neryth-staging" % cfg.get("name"))

vol_names = {}
for key, v in (cfg.get("volumes") or {}).items():
    name = (v or {}).get("name", "")
    vol_names[key] = name
    if (v or {}).get("external"):
        bad.append("volume %s is external" % key)
    if not name.startswith("neryth-staging_"):
        bad.append("volume %s resolves to %r (must start with neryth-staging_)" % (key, name))
    if ("volume", name) in live:
        bad.append("volume %s collides with a LIVE volume %r" % (key, name))
ok.append("volumes: " + ", ".join(sorted(vol_names.values())))

net_names = {}
for key, n in (cfg.get("networks") or {}).items():
    name = (n or {}).get("name", "")
    net_names[key] = name
    if (n or {}).get("external"):
        bad.append("network %s is external" % key)
    if not name.startswith("neryth-staging_"):
        bad.append("network %s resolves to %r" % (key, name))
    if ("network", name) in live:
        bad.append("network %s collides with a LIVE network" % key)
ok.append("networks: " + ", ".join(sorted(net_names.values())))

published = []
for sname, s in (cfg.get("services") or {}).items():
    if s.get("container_name"):
        bad.append("service %s sets container_name" % sname)
        if ("container", s["container_name"]) in live:
            bad.append("service %s container_name collides with a live container" % sname)
    for flag in ("privileged",):
        if s.get(flag):
            bad.append("service %s is %s" % (sname, flag))
    for flag in ("network_mode", "pid", "ipc", "userns_mode", "cgroup"):
        if s.get(flag) in ("host",):
            bad.append("service %s uses host %s" % (sname, flag))
    image = s.get("image", "")
    if not (image.startswith("neryth-staging-") or image.startswith("sha256:")):
        bad.append("service %s image %r is neither neryth-staging-* nor a local image ID" % (sname, image))
    if ("image", image) in live or image.split(":")[0] in ("neryth-app", "neryth-frontend") or image.startswith("neryth-rollback-"):
        bad.append("service %s image %r is a LIVE image name" % (sname, image))
    if s.get("pull_policy") != "never":
        bad.append("service %s pull_policy is %r (must be never: no registry pulls)" % (sname, s.get("pull_policy")))
    for v in s.get("volumes") or []:
        if v.get("type") == "bind":
            src = v.get("source", "")
            if not src.startswith(clone + "/") or "docker.sock" in src:
                bad.append("service %s bind-mounts %r (outside the staging clone)" % (sname, src))
        elif v.get("type") == "volume":
            src = v.get("source", "")
            if src not in vol_names:
                bad.append("service %s mounts undeclared volume %r" % (sname, src))
        elif v.get("type") not in ("tmpfs",):
            bad.append("service %s has unexpected mount type %r" % (sname, v.get("type")))
    for key in (s.get("networks") or {}):
        if key not in net_names:
            bad.append("service %s attached to undeclared network %r" % (sname, key))
    for p in s.get("ports") or []:
        published.append((sname, str(p.get("published")), p.get("target"), p.get("host_ip", ""), p.get("protocol")))

# Resource contract: hard memory limit everywhere, never restart on its own, first victim of the OOM killer.
# Total of what runs at the same time (all long-running services + the browser tools container) must stay <= 5 GiB.
MEM_BUDGET_MIB = 5120
mem_total = 0
for sname, s in (cfg.get("services") or {}).items():
    lim = (((s.get("deploy") or {}).get("resources") or {}).get("limits") or {}).get("memory") or s.get("mem_limit")
    try:  # compose prints bytes (int or numeric string); tolerate "512M" style too
        txt = str(lim).strip().lower()
        mult = {"k": 1024, "m": 1024 ** 2, "g": 1024 ** 3}.get(txt[-1:], 1)
        mib = int(float(txt.rstrip("kmgb")) * mult) // (1024 * 1024)
    except (TypeError, ValueError, IndexError):
        mib = 0
    if mib <= 0:
        bad.append("service %s has no memory limit" % sname)
    if sname not in ("migrate", "seed"):  # migrate/seed run before backend/worker exist
        mem_total += mib
    if s.get("restart") != "no":
        bad.append("service %s restart is %r (must be \"no\")" % (sname, s.get("restart")))
    if s.get("oom_score_adj") != 500:
        bad.append("service %s oom_score_adj is %r (must be 500)" % (sname, s.get("oom_score_adj")))
if mem_total > MEM_BUDGET_MIB:
    bad.append("memory limits add up to %d MiB (running together), budget is %d MiB" % (mem_total, MEM_BUDGET_MIB))
else:
    ok.append("memory limits running together: %d MiB (budget %d MiB); restart=no, oom_score_adj=500 on all services" % (mem_total, MEM_BUDGET_MIB))

if sorted((p[1], p[2]) for p in published) != [("8443", 8443)]:
    bad.append("published ports must be exactly host 8443 -> container 8443, got %r" % [(p[0], p[1], p[2]) for p in published])
else:
    p = published[0]
    if p[3] not in ("0.0.0.0", ""):
        bad.append("published port host_ip is %r, expected 0.0.0.0 (IPv4 only)" % p[3])
    if p[0] != "frontend":
        bad.append("port 8443 published by %s, expected frontend" % p[0])
    ok.append("published ports: %s %s:%s -> container %s/%s (container port is 8443, NOT 80/443)" % (p[0], p[3], p[1], p[2], p[4]))

for line in ok:
    print("  ok   " + line)
for line in bad:
    print("  FAIL " + line)
sys.exit(1 if bad else 0)
