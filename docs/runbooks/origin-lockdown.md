# Origin lockdown runbook

Status: **PREPARED — NOT AUTHORIZED FOR EXECUTION**

Scope: production Cloudflare, host firewall/`DOCKER-USER`, Caddy trusted-proxy policy, and rollback.
Owner approval is required before any mutation.

## Objective and invariants

- Public HTTP/HTTPS reaches the origin only through current Cloudflare proxy ranges.
- Authenticated Origin Pulls (or an equivalent mTLS contract) proves proxy identity.
- A direct request to the origin IP cannot obtain an application response, even with a forged `Host`, `SNI`, `CF-Connecting-IP`, or `X-Forwarded-For` value.
- SSH remains reachable through the approved administrative path throughout rollout.
- Caddy and Express trust a client-IP header only after the network and certificate trust boundaries are active.
- WebSocket, upload, health, login, and an authenticated read are verified through Cloudflare before rollback is cancelled.

## Required evidence before approval

1. Exact production SHA, current Caddy configuration checksum, and current firewall/`DOCKER-USER` export.
2. Current official Cloudflare IPv4/IPv6 range source, retrieval time, and checksum.
3. Cloudflare zone/rule export with secret values redacted.
4. Two tested SSH sessions from the approved administrative source.
5. A five-minute automatic rollback unit/timer whose command and status have been reviewed in a second session.
6. A named operator, observer, abort authority, incident channel, and maintenance window.
7. A recent validated backup and the application rollback command for the exact deployed SHA.

If any item is missing, stop before mutation.

## Rollout sequence

### 1. Capture and validate

- Export nftables/ufw and `DOCKER-USER` state without changing it.
- Record listeners and confirm databases, Redis, and internal services are not publicly bound.
- Validate the proposed ruleset offline. Preserve established SSH sessions and related return traffic.
- Confirm Cloudflare proxying, TLS mode, Origin Pull certificate state, WebSocket support, upload limits, and health endpoint behavior.
- Record the direct-origin baseline from an external test host using only a bounded unauthenticated request.

### 2. Arm rollback

- Install a one-shot rollback action that restores the captured firewall state.
- Schedule it for five minutes and verify the timer from the observer session.
- Do not cancel the timer until every verification below passes.
- If either SSH session drops unexpectedly, immediately invoke rollback; do not debug in place.

### 3. Apply in narrow stages

1. Enable and verify authenticated origin identity.
2. Allow established traffic, loopback, required internal/container traffic, and the approved SSH path.
3. Allow ports 80/443 only from the reviewed Cloudflare IPv4/IPv6 sets.
4. Deny other direct HTTP/HTTPS traffic in both the host input path and Docker forwarding path.
5. Only after network trust is proven, update Caddy/Express trusted-proxy handling so untrusted requests cannot choose `req.ip`.

Never paste provider tokens, private keys, environment values, or full certificate material into the command log or audit report.

### 4. Verify before cancelling rollback

Run from both a normal client and a separate external origin-probe host:

- Cloudflare DNS/TLS and `/api/health/live` succeed.
- Login page and one synthetic authentication failure preserve the expected response contract.
- An authenticated tenant-scoped read succeeds with no cross-tenant data.
- Socket.IO uses the canonical configured path and completes a real handshake.
- A bounded upload reaches the application and is rejected when its bytes do not match its declared type.
- Direct origin by IP plus SNI/Host refuses the connection or returns a non-application denial.
- Forged `CF-Connecting-IP` and `X-Forwarded-For` do not change application client identity on the direct path.
- Origin request telemetry corresponds to the Cloudflare test set; there is no unexpected direct traffic.

Only the named observer may approve cancellation of the automatic rollback timer.

## WAF staging after origin lock

1. Run managed and custom rules in log-only mode for at least 48 hours.
2. Replay the signed staging bot corpus and full golden business flow.
3. Move high-confidence automation/login abuse to managed challenge.
4. Block only rules with zero golden-flow false positives and a documented rollback owner.
5. Keep separate budgets for login/reset, generic API, AI, upload, export/report, webhook, and Socket.IO traffic.

## Abort and rollback criteria

Rollback immediately for SSH instability, health failure, authentication regression, WebSocket failure, upload regression, IPv6 reachability loss, unexpected 5xx increase, a challenge loop, or any client-IP attribution mismatch. Restore the captured network rules first, then restore the previous immutable application/Caddy SHA if required. Preserve redacted timestamps and rule identifiers for the incident record.

## Current blocker

The read-only audit proved that direct origin access and untrusted client-IP header influence remain possible. Production firewall, Cloudflare, Caddy, and deploy mutations were not authorized in this task, so this runbook is intentionally unexecuted and the edge gate remains **HOLD**.
