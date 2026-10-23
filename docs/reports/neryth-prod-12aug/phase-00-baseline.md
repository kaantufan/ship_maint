# Neryth_prod_12Aug — Task 1 Baseline Raporu

- Durum: **TASK_1_BASELINE_COMPLETE / SCOPE_CHECKPOINT_PENDING**
- Yakalama zamanı (UTC): 2026-08-12T08:02:52Z
- Çalışma kapsamı: yalnızca salt-okunur iki checkout denetimi ve bu üç kanıt dosyasının üretimi. Feature koduna, branch/worktree oluşturma işlemine, stage/index'e, kullanıcı dirty/untracked dosyalarına ve dış sisteme dokunulmadı.
- Kullanıcı dirty/untracked içerikleri okunmadı; yalnız yol, mode, byte ve SHA-256 metadata'sı alındı. `backend/security-verification-results 2.json`, `tmp/` altındaki RAG artifact'leri ve diğer untracked içerikler artifact'e kopyalanmadı.

## Exact source snapshots

| Checkout | Branch | HEAD | Git tree | Upstream / divergence | Merge-base |
|---|---|---|---|---|---|
| /Users/kaantufan/Desktop/neryth | server_switch | a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054 | ac69f99d945a5ce569fd6c62655ce8420b4259bd | origin/server_switch; 0 behind / 46 ahead | a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054 |
| /Users/kaantufan/Desktop/neryth-mobile-v1 | codex/mobile-app-v1 | f0c52956038410dc9b7d45fbf89f680a74ccb1d4 | f7b97c5a5d6009486a341d0b946e86c17d45bcee | no upstream; vs server_switch: 46 behind / 119 ahead | 6e1b3c7c734cb05f498f5a1dcf87a24813c8d9b3 |

Planın gözlemlediği server SHA ile mevcut HEAD birebir eşleşiyor; yine de Task 2'ye geçiş için bunun insan tarafından onaylanan release base'i olduğu ayrıca teyit edilmelidir.

## Initial git status (report capture öncesi)

Server checkout:
```
 M .superpowers/sdd/progress.md
?? "backend/security-verification-results 2.json"
?? docs/plans/NERYTH_TELEMETRY_MASTER_PLAN_V8.html
?? docs/plans/Neryth_Telemetry_Master_Plan.html
?? docs/plans/Neryth_Telemetry_Master_Plan.md
?? docs/superpowers/plans/2026-07-28-live-critical-workflow-remediation.md
?? docs/superpowers/plans/2026-08-12-neryth-prod-12aug.md
?? "frontend/src/config/routeLabelRegistry.test 2.tsx"
?? tmp/
```

Mobile checkout:
```
 M scripts/mobile-e2e/android-build-control.mjs
 M scripts/mobile-e2e/android-debug-scan.mjs
?? "scripts/mobile-e2e/android-build-control 2.mjs"
```

Server dirty/untracked count: tracked/index entry 1, untracked status entry 8. Mobile: tracked/index entries 2, untracked status entry 1. `tmp/` için manifest, 56 regular file entry'sini recursive olarak içerir. Server tracked diff: 1 file, +48/-0. Mobile tracked diff: 2 files, +48/-8. Her iki checkout'ta `git diff --check` exit 0'dır.

## Protected mobile scanner hashes

`mobile-baseline-files.sha256` içinde üç dosyanın mode/byte/SHA-256 değeri vardır. Özellikle:

- `android-build-control.mjs`: mode `-rwxr-xr-x`, 48050 byte.
- `android-debug-scan.mjs`: mode `-rw-r--r--`, 23441 byte.
- `android-build-control 2.mjs`: mode `-rwx------`, 11110 byte.

Untracked duplicate için archive/delete kararı verilmedi; dosya yerinde korunuyor. Persistent `fstat` blocker'ı henüz çözülmüş sayılmıyor ve bu baseline feature/release kanıtı değildir.

## Branch/worktree registry gözlemi

`git worktree list --porcelain` salt-okunur çalıştırıldı. İlgisiz birçok mevcut worktree ve prunable kayıt görüldü; hiçbir kayıt temizlenmedi, prune edilmedi veya yeniden bağlanmadı. Mobil checkout zaten kayıtlı bir worktree'dir. `codex/Neryth_prod_12Aug` ve entegrasyon branch'leri bu checkpoint'te henüz oluşturulmadı.

## Tool baseline

| Tool | Result |
|---|---|
| Node | v24.6.0 (CI contract Node 22.13; version drift) |
| npm | 11.5.1 |
| Docker | Docker 29.6.1 |
| Java | usable runtime yok; **MISSING_TOOL** |
| Xcode | Xcode 26.1.1 |
| xcrun | xcrun version 72 |
| adb | **MISSING_TOOL** |
| sdkmanager | binary mevcut fakat invocation `test: : integer expression expected`; **UNVERIFIED** |
| ANDROID_HOME / ANDROID_SDK_ROOT / JAVA_HOME | unset |

Provider secret, SSH config, Keychain/GPG, `.env*` veya gerçek kullanıcı verisi okunmadı.

## Plan/scope preflight

- `git diff --check` (server + mobile): PASS, exit 0.
- Plan TODO/TBD/FIXME/PLACEHOLDER taraması: PASS; eşleşme yok.
- Plan production command taraması: yalnız hard-stop/dry-run bölümlerindeki beklenen referanslar bulundu; deploy/DNS/write-enable/provider publish/store submit çalıştırılmadı.
- Global excluded scope korunacak: otomatik ödeme/faturalandırma, paywall, WhatsApp Business, sensör/edge, harici telemetri, telemetri işleme ve OCR.
- Web PWA hassas offline mutation açılmayacak; safe snapshot/draft + `ONLINE_REQUIRED` sınırı korunacak.
- Tenant/facility izolasyonu, deny-by-default RBAC ve secret-free artifact kuralları release blocker olarak kabul edildi.

## Son 30 commit — server

```
a6e9ad2 fix(ops): align candidate paths with deploy user
2a7c55f fix(ops): enforce effective ssh baseline
86d69bc fix(ops): correct bootstrap memory receipt
3b0f969 fix(ops): harden server bootstrap handoff
139a09e test(ops): stabilize bootstrap signal gate
6d2bd78 fix(auth): invalidate credentials at bcrypt boundary
3b6e1f9 test(release): type manual middleware coverage
00a2374 test(release): close server switch coverage gaps
4412162 fix(a11y): make dark card surfaces opaque
10405b1 fix(a11y): make setup checklist contrast deterministic
b75dec6 fix(auth): prepare tenant-routed login scenarios
ba82a8a fix(auth): route shared-host e2e logins by tenant
ba0e0c4 fix(rehearsal): satisfy production startup isolation
cbe4b2c fix(release): enforce frozen identity and photo writes
c2a1dd1 fix(cutover): close commissioning and activation gaps
2e63d95 fix(admin): preserve route and test isolation
54ba19a test(ops): wire server switch release gates
ef28270 feat(ops): add guarded server cutover bootstrap
11c8330 test(ops): gate external server switch candidate
f986c39 feat(storage): verify private app bucket commissioning
065a1b6 fix(cutover): invalidate sessions across server switch
7d5d3dc fix(storage): isolate production backup credentials
6c28a45 fix(ops): make alert evidence recorder executable
5c80748 fix(ops): gate schedules on commissioning evidence
5348f25 fix(recovery): boot recovered app with production contract
c7e93c4 fix(config): isolate production credentials
69c60f6 fix(worker): validate production storage before readiness
f2dc638 docs(ops): define production recovery monitoring env
1583862 docs(ops): align schedule state path
7180bd9 test(load): enforce server switch latency gate
```

## Son 30 commit — mobile

```
f0c5295 fix(mobile): bound debug bundle extraction
7f804f5 fix(mobile): canonicalize native library ordering
bd2d0fc fix(mobile): derive native inventory from debug scan
fdf0062 fix(mobile): preserve bound digest delimiters
97e0997 fix(mobile): reject unbound hexadecimal evidence
0c0f7cc fix(mobile): preserve Android debug scan evidence
2589b65 fix(mobile): resolve packaged Android CA references
81b0ec5 fix(mobile): constrain Android E2E to arm64
57f1c65 fix(mobile): bind Android debug network policy to APK
4b1b4c2 fix(mobile-e2e): retry authenticated Android lock release
d701e18 fix(mobile-e2e): recover failed Android lock creation
6f038f8 fix(mobile-e2e): harden Android build control recovery
68787fa fix(mobile-e2e): bind Android build control lifecycle
bd295bd fix(mobile-e2e): atomically patch Android Gradle
bf83779 fix(mobile-e2e): pin Expo Android Gradle template
294e854 fix(mobile): pin Expo Gradle traversal
74515fc fix(mobile): reject bracket Gradle ownership
8dc1dc6 fix(mobile): reject dynamic Gradle ownership
336eff0 fix(mobile): close Groovy literal bypasses
8ab71fb fix(mobile): lex Android Gradle ownership
6264780 fix(mobile): harden Android diagnostic cleanup
3c29fd9 fix(mobile): calibrate Android release evidence bounds
656d325 fix(mobile): harden push provider classification
73d730f fix(mobile): add Android permission fallbacks
1f77ffc fix(mobile): bind Android release package evidence
0badf61 feat(mobile): add direct APNs and FCM providers
4ad5dc1 fix(mobile): harden native evidence parsing
5c138ea test(mobile): verify postgres sync conflicts
d242d07 fix(mobile): bound Android evidence inventory
1ddebf3 test(mobile): integrate Android native E2E evidence
```

## Task 1 checkpoint kararı

**BLOCKED_FOR_NEXT_TASK / APPROVAL_REQUIRED.** Plan Task 1, baseline ve kapsamın insan tarafından onaylanmasından önce Task 2 worktree/branch oluşturmayı yasaklıyor. Ayrıca plan metninde “excluded altı özellik” denirken Global Constraints listesinde yedi ayrı dış kapsam maddesi var; bu sayım çelişkisi implementation başlamadan netleştirilmeli. Mevcut baseline raporu ve exact base SHA için onay gelmeden branch, scope guard veya feature kodu oluşturulmayacak.


