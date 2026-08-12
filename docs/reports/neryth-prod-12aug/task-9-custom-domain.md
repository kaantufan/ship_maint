# Task 9 — Custom-domain staging zinciri

Durum: `PARTIAL_STATIC_ONLY` (external staging/provider gate açık)

- Implementation SHA: `e53ff4f` (`feat(domains): add staged custom-domain lifecycle`)
- Parent/base: `1bba141671daac611f354e46b22783dff18baa75`
- Scope: tenant/domain-bound ownership challenge digest, IDNA normalization,
  private/reserved/platform host rejection, explicit status-transition helper,
  additive Prisma fields/migration, TXT challenge before CNAME verification,
  and loopback-only dry-run/execute refusal harness.
- Tests: backend custom-domain + admin route `74/74` passed; staging launcher
  contract `2/2` passed; `bash -n` passed; `git diff --check` passed.
- Skip/block: `npx prisma validate` is blocked by missing `DIRECT_URL` in this
  isolated environment. No disposable PostgreSQL, DNS, TLS, Cloudflare or
  certificate-provider readback was available. No provider mutation ran.
- Safety: raw challenge is not persisted; only a purpose/tenant/domain-bound
  SHA-256 digest is stored. Ownership verification leaves the domain in
  `OWNERSHIP_VERIFIED` with `verified=false`; activation/TLS remains a separate
  approved action. Existing legacy rows retain the compatibility CNAME path.
- Open risks: TXT/CNAME and TLS behavior need real disposable staging readback;
  public suffix list and provider-specific certificate behavior require the
  staging owner review. The current admin delete route remains a hard delete
  compatibility path and needs a future `REVOKED` migration/API decision.
- External gate: `READY_FOR_APPROVAL_NOT_DEPLOYED`; production DNS and provider
  publish are intentionally not run.
