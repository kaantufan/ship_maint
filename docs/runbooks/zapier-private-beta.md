# Zapier private-beta runbook

Status: `INTERNAL_READY_PROVIDER_ACTION_REQUIRED`. This runbook does not
authorize `zapier push`, provider publication or production tenant access.

## Internal verification

From `zapier-integration/`:

```bash
npm ci
npm test
npm audit --audit-level=high
```

Expected internal result:

- contract tests pass;
- the runtime-core schema validator reports zero structural failures;
- the complete local dependency audit reports zero high/critical findings;
- `package-lock.json` remains unchanged after the clean install.

The repository intentionally does not install `zapier-platform-cli`. Provider
login and publication require a separately audited disposable owner toolchain;
the repository validation path must not inherit that release CLI's dependency
graph.

## Private-beta key

Create a dedicated Neryth API key with only the permissions and facilities the
Zap requires. Record the one-time raw value directly in Zapier's encrypted auth
field; never paste it into tickets, logs or repository files. Authentication
must return the expected tenant, permissions and non-empty facility IDs from
`/api/external/auth`.

Rotate the key after staff turnover or suspected exposure. Confirm the old key
returns `401` and the replacement still returns the same scope. Revoke it when
the beta ends.

## Connector behavior

- Trigger: polls `GET /api/external/work-orders` in pages of 50 and deduplicates
  by stable work-order ID.
- Action: sends `POST /api/external/work-orders` with one immutable
  `Idempotency-Key` per Zap run. An uncertain retry must reuse the same key and
  payload; payload changes require a new key.
- Retry: `429` and transient server errors are bounded/retryable. Validation,
  permission and facility-scope `4xx` responses require user correction.

## External provider gate

Before customer invitations, the owner must separately review Zapier branding,
auth help links, dynamic facility/part dropdown warnings, private-beta support
ownership and provider-side behavior in a disposable sandbox. Store the
provider receipt outside source control. Publication and production enablement
remain explicit human approvals.
