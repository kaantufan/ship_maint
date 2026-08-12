# Neryth_prod_12Aug — Task 19 Mobile Branch Audit

- Durum: **MOBILE_FIX_CANDIDATE / NOT_RELEASE_READY**
- Yakalama zamanı (UTC): `2026-08-12T10:12:08Z`
- Kaynak worktree: `/Users/kaantufan/Desktop/neryth-mobile-v1`
- Kaynak branch / base / integration commit: `codex/mobile-app-v1` / `f0c52956038410dc9b7d45fbf89f680a74ccb1d4` / `d77d1a242014c0ab76dcab5fffce242cfd13a26a`
- Product worktree: `/Users/kaantufan/Desktop/neryth-prod-12aug` (`codex/Neryth_prod_12Aug`, `cf0625acd28c12180c6cd21c859914419ca29dbb`)

Bu denetim, mobile worktree içeriğini product checkout'a kopyalamaz. Hash'ler salt-okunur okunmuş ve yalnız yanındaki [`mobile-dirty.sha256`](mobile-dirty.sha256) kanıt makbuzuna yazılmıştır. Product checkout'ta bu iki rapor dışında dosya değiştirilmedi.

## Baseline ile karşılaştırma

Task 1 baseline kaydı `mobile-baseline-files.sha256`, mobile checkout'un aynı HEAD/tree snapshot'ında üç korunan dosyayı kaydetmişti. Güncel durum:

| Dosya | Baseline SHA-256 | Güncel SHA-256 | Mode / byte | Karar |
|---|---|---|---|---|
| `android-build-control.mjs` | `ca47b34620115b133206a968a36538517b6f36b62fbdd1918b1f63a54cd4d991` | `e60dc3269a1488d1dd0a82f5cada74a6e7a1233f5c753e519b0d6e7770abbec7` | `-rwxr-xr-x` / 48111 | Task 20 lifecycle helper değişikliği |
| `android-debug-scan.mjs` | `cf6258793e545036506fc896d3049d4e7f28a6cbab85d3f2913f851a588ca78a` | `ce3ee6df63797868297caa7eb98b9630145068dda63c41fc22bb4272b1697049` | `-rw-r--r--` / 23469 | Task 20 scanner recovery değişikliği |
| `android-debug-scan.test.mjs` | baseline'da dirty değildi | `5d55813f48a99feb20d407aa5051a8e191a45fbf82b7bc265026c004bcf044b6` | `-rw-r--r--` / 24064 | fstat regression testi |
| `android-build-control 2.mjs` | `8c724019c6e2324c9d549f16df67ac509b18b060bd3899e54d19f7c4ef685c1b` | aynı | `-rwx------` / 11110 | Untracked duplicate korunmuş; silinmedi, yeniden adlandırılmadı, stage edilmedi |

Kaynak mobile branch'in Task 1 tabanı `f0c52956038410dc9b7d45fbf89f680a74ccb1d4` commit'idir. Yukarıdaki üç tracked dosya artık `d77d1a242014c0ab76dcab5fffce242cfd13a26a` integration commit'indedir; mobile worktree'de yalnız korunmuş untracked duplicate kalmıştır. Product checkout'ta `scripts/mobile-e2e/` dizini bulunmadığından bu rapor bir entegrasyon referansıdır; product source değişikliği değildir.

## Fstat artifact lifecycle kanıtı

İlk üç descriptor `fstat` çağrısını `EIO` ile bozan deterministik regression testi eklendi. Beklenen davranış: işlem yüksek sesle başarısız olur, descriptor kapanır ve created-but-unverified `manifest.xml` çıktısı güvenli biçimde silinir. Bu, daha önce kalabilen sıfır-bayt artifact'i kapsar.

- `node --test scripts/mobile-e2e/android-debug-scan.test.mjs`: **12/12 PASS**
- `node --test scripts/mobile-e2e/android-runner-safety.test.mjs`: **75/75 PASS**
- `git diff --check`: **PASS**

## Entegrasyon ve release sınırı

Mobile integration SHA'sı `d77d1a242014c0ab76dcab5fffce242cfd13a26a`'dır (tree: `4d1590aecf861c527b270c74fb5f21a828f3756e`). Product checkout'taki bu iki doküman mobile commit'ini içermez ve bağımsız olarak stage/commit edilmemiştir.

Fiziksel Android cihazı, ADB ve doğrulanmış Android toolchain bu lane'de mevcut değildir. Bu nedenle bu kanıt **cihaz E2E, mağaza dağıtımı veya production release kanıtı değildir**. Durum açıkça **NOT_RELEASE_READY** olarak kalır.
