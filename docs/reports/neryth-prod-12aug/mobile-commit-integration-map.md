# Mobile → product integration map

Bu liste mobil branch'in tamamını merge etmez. Her satır immutable SHA, kategori,
önkoşul, migration/test/security evidence ve kararı ayrı taşır. Çalışma sırası
`shared → schema → auth/device → sync → attachment → field operations → native runtime → e2e/build` dışına çıkamaz.

| SHA | Category | Depends on | Touched-path family | Migration | Tests/evidence | Security review | Decision |
|---|---|---|---|---|---|---|---|
| `4b1b4c2b9a410fe4970d56c587cc6db4e268205b` | ops | none | Android lock-release runner | none | authenticated retry tests in mobile branch | reviewed; no product merge | REVIEW_ONLY |
| `57f1c65bf67e3d0700f8eccb3056793e823589f3` | native runtime | ops | Android network-policy plugin and scan contracts | none | native runner and contract tests | APK binding requires independent review | REVIEW_ONLY |
| `81b0ec5b1de657d2a89bf52306d1e89bca28fbca` | native runtime | native runtime | arm64 Android E2E constraints | none | scanner, receipt, and runner tests | device/toolchain evidence absent | REVIEW_ONLY |
| `2589b6515ff468a44a93e7303819919eab3d12a8` | native runtime | native runtime | packaged Android CA reference handling | none | scanner and receipt tests | certificate path must be revalidated | REVIEW_ONLY |
| `7f804f5e8301e72c483d267e7289c5ba2af310f9` | native runtime | native runtime | deterministic native-library ordering | none | debug-scan regression tests | static evidence only | REVIEW_ONLY |
| `d77d1a242014c0ab76dcab5fffce242cfd13a26a` | e2e/build | native runtime | Android scanner/control artifact lifecycle | none | scanner 12/12, runner 75/75 | fstat lifecycle closed; device proof absent | SEPARATE_MOBILE_REVIEW |

## Conflict boundary

- Server-switch auth/email/tenant/facility/queue/ops changes are not assumed
  compatible with any mobile route/service commit; a three-way contract diff is
  required before cherry-pick.
- `d77d1a2` is an evidence-lifecycle fix only; it is not a signed build or
  physical-device approval.
- Migrations must be replayed in a disposable PostgreSQL database on top of the
  product baseline before any integration branch commit.
- No product integration branch receives a wholesale mobile merge in this
  session. Store/provider/device gates remain external.
