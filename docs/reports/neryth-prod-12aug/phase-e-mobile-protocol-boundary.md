# Phase E — Mobile sync and attachment protocol boundary

**Status:** `BLOCKED_MOBILE_PROTOCOL_NOT_IN_PRODUCT`

This is a source-only audit for Tasks 16–17. No mobile code, migration, route,
worker, provider, or test was copied or merged into the product branch.

## Exact revisions audited

| Repository | Branch | HEAD | Relation |
| --- | --- | --- | --- |
| Product | `codex/Neryth_prod_12Aug` | `9b4ce158d4ff8406036f118592c45c649a2d2c43` | audit target |
| Mobile source | `codex/mobile-app-v1` | `d77d1a242014c0ab76dcab5fffce242cfd13a26a` | `server_switch...mobile`: 46 base-only / 120 mobile-only |

The mobile worktree also contains the pre-existing untracked duplicate
`scripts/mobile-e2e/android-build-control 2.mjs`. It was not modified,
archived, deleted, or used as product evidence.

## Exact mobile candidate SHAs

The checker records all 36 commits that touch the Task 16–17 protocol path
families. A hardening commit cannot be silently omitted from a future partial
cherry-pick.

```text
shared:
1967ddd0bcddce2ca99e2264d903dfd200ab8df1
9dc995307e4ee439576e0b9f15b44e082ef94c9b
36c58b34ed3d52a61ad7985044a9e7b5900290d2
c6602b4d5722637b8d13ae8d81653202a6858dba
c5005a3dc941bee075f97b7e5ee439f2a7080032

auth/device:
5755ebd4255252b46d77529424ed250569d49f33
262f2a1354638717c052988661f8be8948d3bec3
60512c06d9f4de98ee4a05fd38ebe196543833d0
589bbdc55a98f9cb7a5ee5614632af58bfdccd8d
4aa0046d2071dabd0d791c9e6197f16d1e6b2ebc

sync:
ff7aa44a68f9a9dfad2dcc384266a711445a496d
6bba176bf129c0d846760d4808a441dd06688c0b
173914f21039c7dbd4d5bc9fdcc1bfac4528bb76
8588522a8c1984859810adb22406be4833903481
a18db0105f6a8e83e36ae4b75bf1334aaece2e28
36c5e8dddca7cf86a58d4f16af1bbeaf42d19188
807f6878b70d5c05cf8cfdcf5c45c7a4f364e5f9
61ace236bc0240724412e12702e3f5db27c8e909
74a800e3c0c01352617d3385e9c86d808e979950
eb37918ad63c0dcf4f7a52ab25d9db8d205c218a
1c2a7283fba55a0a87aad701aad5fc680dee0b1c
f77a253a623c8a0c3606138c166c5c484ffbe734

attachment:
0ffe71efd04599177d3d5abb219c5994a3fdf88f
ad402ef1bdad26e5531ee0d33933e492210ee4f2
78ab982b4263752724a53ecd9ce32ba8f75e040a
ec68259ec73b164daff207a39e5ed1c5749c7925
71938b046fa8523973b8cb692a84eac5aa6a1640
6731094e18dfc169accd8c734b52fa18d98eae9e
56f286467f0b168115388a16279d9c83ba1e578d
2895ac3223ca8ddd4271e103a81e159ef1265cad
69158ba13ea8615f7e94c2ac952b441530508a16
343320161296e67783251d1f1515798b405558bc

field operations:
ddb8ca7ed547bd0c10a8112f1a226604c47080f3
66af94f024a62adc00e6d6b693148f57d50f3e32
067d2c23bfcd765bf7ad80315c62b4b664721984
38f212aa7a565cdb91230d6eabda0ebf268ee03e
```

## Product absence and external gates

All 13 server/shared source paths named by the plan are absent from the
product branch, including `mobile.ts`, the auth/authorization services, sync
protocol/service/processor/worker, field operations, and attachment runtime /
service. All 11 mobile migrations from
`20260804231000_mobile_auth_device` through
`20260805120000_mobile_attachment_late_recovery_fencing` are also absent.
The product's generic `DeviceSession` and JSON attachment/evidence fields are
not evidence of the missing device-bound sync/attachment protocol.

| Gate | Result | Reason |
| --- | --- | --- |
| PostgreSQL migration replay / rollback | **SKIPPED** | No disposable PostgreSQL run was authorized or available for this audit |
| Device/emulator offline convergence | **SKIPPED** | No device/emulator run was authorized or available |
| Provider late-completion exercise | **SKIPPED** | No provider/runtime integration exists on the product branch |

## Fail-closed risks

- **Tenant isolation:** `TENANT_SCOPE_UNPROVEN` — no product mobile route or
  service proves tenant-scoped Prisma access and principal re-authorization.
- **Facility isolation:** `FACILITY_SCOPE_UNPROVEN` — no product integration
  proves assigned-facility checks, facility revoke handling, or RBAC parity.
- **Replay/idempotency:** `REPLAY_IDEMPOTENCY_UNPROVEN` — no product queue,
  `clientMutationId` uniqueness, base-version conflict path, or replay rejection
  can be exercised.
- **Attachment races:** `ATTACHMENT_RACE_UNPROVEN` — no product
  prepare/allocate/upload/complete fencing, provider timeout handling, late
  completion ownership check, or lease-bounded orphan cleanup exists.

These are blocking contract gaps, not claims that the mobile candidates are
safe to merge as-is. A future integration must perform a three-way auth /
tenant / facility diff, replay every migration on disposable PostgreSQL, and
run the sync/attachment race tests before any route or worker promotion.

## Machine-readable evidence

```bash
node --test scripts/check-mobile-protocol-boundary.test.cjs
node scripts/check-mobile-protocol-boundary.cjs
```

The test suite passes. The checker exits non-zero by design and emits JSON with
`status: "BLOCKED_MOBILE_PROTOCOL_NOT_IN_PRODUCT"`,
`promotion_allowed: false`, all 36 candidate SHA attestations, 13 missing
source paths, 11 missing migrations, explicit PostgreSQL/device skips, and the
four blocking risk codes. Missing source roots or candidate SHAs produce
`FAILED_GUARD`, never a green result.

No deploy, DNS/provider/store action, database mutation, device mutation, or
mobile checkout occurred.
