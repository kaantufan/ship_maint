# 14 — Deploy record (2026-11-14) and abuse-protection hardening

Newest document; where it disagrees with 00–13 it wins.

## 1. What was deployed

| Item | Value |
|---|---|
| Release | PR #29 merged into `codex/security-phase0-20261028` as `4233eb21ffbf88d3253f238d645be3ba5185fc90` (merge commit; tree identical to the tested PR head `fd6f779d`) |
| Stage 1 | 15:02–15:14Z, `deploy.sh --expected-sha 4233eb21… --branch codex/security-phase0-20261028`, `SELF_REGISTRATION_MODE=evaluation`, exit 0, no rollback |
| Stage 2 | 15:18–15:19Z, `deploy.sh --reapply-env`, `SELF_REGISTRATION_MODE=open`, exit 0 |
| Backups | `predeploy_20261114_150200` and `predeploy_20261114_151821`, both acknowledged by the owner Mac |
| `.env` backups on the host | `.env.bak-20261114T150145Z-open-signup`, `.env.bak-20261114T151819Z-mode-open` |
| Rollback images | `neryth-rollback-{backend,worker,frontend}:7c7cff491b6f` |

`.env` changes (non-secret): `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=default`, `SENDGRID_INVITATION_SMTP_ENABLED=false`, `SENDGRID_EVENT_WEBHOOK_ENABLED=false`, `EMAIL_MAILBOX_PROBE_ENABLED=true`, `SELF_REGISTRATION_MAX_PER_HOUR=30`, `SELF_REGISTRATION_MODE=open`.

Verified after the deploy: `/api/health` ok; `GET /api/v1/register/config` → `open` / `free`; migrations `20261114120000_work_order_child_indexes` and `20261114130000_email_suppressions` applied; backend log "Email transport configured … smtp", zero error-level lines; all containers healthy; monitor "All checks passed" (SendGrid check skipped as disabled); landing `/en/mobile/`, `/tr/mobil/`, pricing pages 200 with the Free column; the sign-up page shows the Free-plan copy; APK at `https://neryth.com/downloads/android/neryth-cmms-1.0.0-1.apk` → 200, `application/vnd.android.package-archive`, `attachment`, range requests 206, full download SHA-256 `92d5c78a…ca0ae` (matches the build), every other `/downloads` path 404 (`/downloads/.gitkeep` 403), mount read-only.

Not verified: a sign-up with a real mailbox end to end (needs the owner: password and Turnstile), the APK signing in against production on a phone, iOS (no build yet).

## 2. Abuse-protection inventory (after PR #29)

Already in place: correct client IP behind Cloudflare/Caddy; Cloudflare-only gate on apex/www/app/wildcard; DB-backed account lockout; Redis-backed platform-admin limits; Turnstile (fail-closed) on login, sign-up and resend; sign-up ceiling; body/depth limits; AI, upload, QR and download limits; pagination caps; SSRF guard with IP pinning; upload type checks + ClamAV; CSV formula guard; nonce CSP; rotating refresh tokens. Note: `check:raw-sql` checks tenant scope of raw SQL, it is not an injection detector; parameterisation relies on Prisma and review.

## 3. Hardening (PR #30) — deployed 2026-11-14 16:54–17:03Z as `8a39ec65dbc02bee84240a99b91df8da09b0cc85`

Deploy: one stage, no `.env` change, no migration, exit 0, no rollback; backup `predeploy_20261114_165423` acknowledged by the owner Mac; rollback images `neryth-rollback-*:4233eb21ffbf`. Verified live: health and `register/config` (`open`/`free`); `rl:general` keys present in Redis and no "Rate-limit Redis store unavailable" warning (the shared store is in use); zero error-level backend lines; `/ws` Engine.IO handshake 200 and WebSocket upgrade 101 through Cloudflare; APK 200 with unchanged SHA-256; from a non-Cloudflare peer, both `SNI app + Host app` and `SNI app + foreign Host` straight to the origin are aborted without a response. Not verified live: the 64MB cap with a real upload, a photo upload of 5 files, login lockout behaviour for a shared-IP crew, the foreign-Host path before the change (it was reproduced only in a local container).

| Gap | Change | Effect on real users |
|---|---|---|
| Every express-rate-limit counter lived in API process memory (reset on each deploy) | `middleware/redisRateLimitStore.ts`: shared Redis counters, atomic Lua increment, 250 ms bound, in-process fallback, never fails a request. Checked against a real Redis 7. | none |
| A crew behind one egress IP shared one budget | General API budget is per signature-verified user (IP when unauthenticated); login, select-workspace, reset-password, verify-email and set-password count only failed attempts; successful logins keep a 120 / 15 min per-IP ceiling | removes lockouts |
| IPv6 address rotation | all IP keys use `/56` | none |
| Mailbox bombing through forgot-password | 3 per hour per tenant and address, same body and 800 ms floor as the normal answer | none; the mails already sent stay usable |
| Unbounded SSE streams, uncapped `limit` on `GET /certificates` | 5 streams per user (oldest evicted); `limit` ≤ 100 | none |
| Direct-to-origin requests with a valid SNI and a foreign `Host` reached the backend through the on-demand `:443` block (reproduced locally) | that block imports `cloudflare_origin_only` | none: custom domains are off and unused in production (flag false, 0 `tenant_domains` rows) |
| No request-body cap, 60 s header read | `request_body max_size 64MB` on the three API proxies (largest legitimate request: 5 × 10 MiB photos), `read_header 10s`; no body/write/idle timeouts | none expected |

Accepted, not changed: a per-user general budget means N verified accounts get N budgets (bounded by the sign-up ceiling and Turnstile); an attacker who knows an address can use up its 3 reset mails per hour (the owner still holds valid links); the `:80` redirect listener keeps the default header timeout; if custom domains are ever enabled the `:443` gate must be replaced first (the Caddyfile comment and the ops-security contract say by what).

## 4. Owner actions (not code; nothing below was changed by the audit)

1. ~~Cloudflare Access in front of `admin.neryth.com`~~ — done 2026-11-14 ~17:30Z at the owner's request: Access application "Neryth admin panel", policy "Neryth platform operators" (Allow, two owner e-mail addresses), login by Cloudflare account or one-time PIN. Verified: unauthenticated requests to the admin host (including `/api`) answer 302 to the Access login; app and landing hosts unaffected; monitor "All checks passed". Not verified: a full owner login through Access into the panel. Still open: the platform admin without TOTP (owner decided to leave it for now; it cannot pass Access because its address is not on the allow list).
2. Host firewall: allow 80/443 only from Cloudflare's published ranges (the Caddy gate is layer 7; this adds layer 4). The ranges must be refreshed when Cloudflare publishes changes.
3. Cloudflare → Security → Events: check whether Bot Fight Mode challenges `/api/` requests from the mobile app or API-key clients; if it does, add a skip rule for `/api/v1/mobile` and `/api/external`.
4. Cloudflare SSL/TLS → Origin Server: Authenticated Origin Pulls (optional, after 2).
5. DMARC from `p=none` to `quarantine` once a funded mail provider with `neryth.com` authentication replaces Gmail SMTP.
6. Postgres `statement_timeout` for the application role (suggested 30–60 s; check the longest report first).

## 5. Still open in the register (abuse-related)

AUTHN-05 tenant MFA, AUTHN-07 API-key expiry, AUTHN-16 sign-up pre-hijack, AUTHN-17 password policy, TEN-06 RLS, INF-02 container hardening, APP-02 PDF sandbox, APP-08 BullBoard mount, INT-19 API-key limiter per process, DEP-01 base images. AUTHN-10 and AUTHN-13 are closed by section 3 once it is deployed.

## 6. Mobile store readiness (PR #31) — deployed 2026-11-14 21:25–21:36Z as `4d51818a9652f72e803f7a99c7590473684cf301`

One stage, no migration, exit 0, no rollback; backup `predeploy_20261114_212533` acknowledged by the owner Mac; rollback images `neryth-rollback-*:8a39ec65dbc0`.

Contents: owner-approved iOS-native mobile redesign and new app icon; App Store compliance fixes (privacy manifest DiskSpace reason, camera text incl. QR, iPhone-only 1.0, iOS build 3, Android versionCode 2); operator notice for mobile deletion requests; Privacy Notice "Mobile app" section, account-deletion pages (EN/TR), Terms sentence; accepted legal version `2026-11-14` in backend and web client.

Push notifications configured the same day: APNs auth key (key id `PSZ94PW8C2`, team `6KXLKKSVSH`, Sandbox & Production) and Firebase project `neryth-cmms` (Analytics and Gemini off). `.env` gained `MOBILE_PUSH_ENABLED=true` and the `MOBILE_PUSH_APNS_*` / `MOBILE_PUSH_FCM_*` variables. Verified from inside the production backend container after the deploy: APNs answers `400 BadDeviceToken` for a dummy device token (credential and topic accepted), FCM issues an OAuth token and answers `400 INVALID_ARGUMENT` for a dummy token with `validate_only`. Not verified: a notification arriving on a real phone.

**Incident (operator error, 20:16–21:23Z).** The two PEM values were first written to `.env` unquoted. `deploy.sh` and Compose read them correctly, but scripts that `source` the file failed at the space in `-----BEGIN PRIVATE KEY-----` (`PRIVATE: command not found`): the monitor's local-PITR check, `wal-archive.sh` and the owner-Mac pull exited 127 and the monitor reported `DATA_PROTECTION_DEGRADED`. The application was not affected and no backup set was due in that window. Fix: single-quote both values (`.env.bak-20261114T212313Z-quote-push-keys` holds the previous file). Verified with bash `source`, the deploy loader and `docker compose config`; monitor back to "All checks passed", Mac pull exit 0. Rule: any `.env` value containing spaces must be single-quoted, and after every `.env` edit run `bash -c 'set -a; . ./.env'` in addition to the deploy loader check.

Verified live after the deploy: health; `register/config` open/free; `/en/account-deletion/` and `/tr/hesap-silme/` 200 and in the sitemap; Privacy Notice shows the mobile section; mobile pages link `neryth-cmms-1.0.0-2.apk` (SHA-256 `0c71a7d2…a7f4`, served 200 with the right length), no iPad wording; `/ws` handshake 200; zero error-level lines in backend and worker; monitor green. Landing Playwright suite 156/156 locally and green in CI.

Mobile binaries: Android `neryth-cmms-1.0.0-2.apk` (same signing certificate as build 1, Firebase config embedded) published on the host; iOS `1.0.0 (3)` uploaded to App Store Connect (app id 6834878813), export compliance answered by the owner (standard algorithms; not distributed in France), status "Ready to Submit".

Not verified / open: a signed-in walk through the redesigned screens on a device; a real deletion-request notice e-mail; a sign-up recording legal version 2026-11-14; TestFlight tester groups (external testing needs a demo account and Beta App Review); App Privacy answers, screenshots and review notes for an App Store submission; host reboot still pending.
