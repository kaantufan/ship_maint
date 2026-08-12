# Custom-domain staging runbook

Custom domains remain a staging-only, approval-gated capability. The backend
stores a tenant/domain-bound challenge digest and uses the explicit lifecycle
`PENDING_OWNERSHIP → OWNERSHIP_VERIFIED → TLS_PENDING → ACTIVE`; failure and
revocation are terminal for the current intent.

Use the local read-only contract check first:

```bash
./scripts/verify-custom-domain-staging.sh \
  --domain tenant.example.com \
  --expected-sha "$(git rev-parse HEAD)" \
  --dry-run
```

The script refuses non-loopback targets and performs no DNS, TLS, Cloudflare,
or provider mutation. An approved disposable staging session must provide an
exact clean SHA, a loopback proxy to the disposable app, provider readback,
ownership/TLS evidence, and rollback evidence. Production DNS and certificate
issuance are outside this session.
