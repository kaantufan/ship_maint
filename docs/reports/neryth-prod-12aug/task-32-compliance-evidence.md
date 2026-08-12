# Task 32 — Compliance evidence lifecycle checkpoint

Durum: `IMPLEMENTED_LOCAL_EVIDENCE_EXTERNAL_BROWSER_GATE_OPEN`

## Sabit kaynak ve kapsam

- Exact product base: `e40f13737af22380571b7d88a69431b8f5d156b9`
- Backend lifecycle commit: `aac0907826ecf18b6f7aa5bee3182219f7a69d14`
- Frontend/E2E commit: `e0506f6605330bcfbb57b25282828ea54d82e62e`
- Branch/worktree: `codex/Neryth_prod_12Aug-compliance` / `/Users/kaantufan/Desktop/neryth-prod-12aug-compliance`
- Parent onayıyla kapsam yalnız yeni `SurveyFinding` tenant delegesi için
  `backend/src/config/tenantPrisma.ts` ve focused isolation testine genişletildi.
- Production, provider, DNS, store ve gerçek kullanıcı verisi değiştirilmedi.

## Uygulanan lifecycle sınırları

1. Certificate renewal yeni ve immutable bir successor üretir; predecessor
   `RENEWED` olur, ikinci successor reddedilir. Renewal geçmişi güncellenemez ve
   lineage içindeki sertifika silinemez.
2. Survey finding normalize edildi: owner, severity, due date, aynı
   tenant/facility corrective work order ve CLEAN closure evidence zorunludur.
   Corrective work order `COMPLETED` olmadan finding kapanmaz.
3. Compliance `compliant` durumu yalnız aynı facility içindeki CLEAN relational
   evidence ve açıklamayla kabul edilir. Unknown/missing evidence paydada kalır
   ve hiçbir zaman pass sayılmaz; `not_applicable` gerekçe ister.
4. Manual revision yeni immutable satır üretir. Her yeni upload/revision
   `NOT_SCANNED` ve `NOT_INDEXED/MALWARE_SCAN_REQUIRED` başlar. CLEAN olmadan
   RAG retry ve compliance/closure evidence kullanımı kapalıdır. Revision
   lineage içindeki doküman silinemez.
5. Genel document upload akışı MIME + uzantı + magic-byte eşleşmesini storage
   yazımından önce doğrular; spoofed PDF fail-closed reddedilir.
6. UI certificate lineage, normalized finding evidence, compliance evidence
   seçimi, malware scan/revision/RAG durumlarını ayrı gösterir. Class workflow
   desteğinin formal class approval olmadığı 11 locale'de açıkça belirtilir.

## TDD kanıtı

- `SurveyFinding` allowlist: RED `2/2 failed` (attacker companyId read/create
  override edilmedi); minimum allowlist eklemesi sonrası `2/2 passed`.
- Spoofed PDF: RED `1 failed` (`201` yerine beklenen `400`); magic-byte
  doğrulaması sonrası focused ve full route suite geçti.
- Certificate history update: RED promise resolve; immutable history guard
  sonrası gerçek PostgreSQL testinde reject.
- Revision-lineage delete: RED `200` yerine beklenen `409`; transactional
  lineage check sonrası `12/12 passed`.
- İlk lifecycle testi eksik service/route yüzeyiyle kırmızı başlatıldı; minimum
  schema/service/route implementasyonu gerçek PostgreSQL üzerinde yeşile döndü.

## Doğrulama özeti

| Kapı | Sonuç |
|---|---|
| Backend focused + real PostgreSQL | `122/122 passed`, `6/6 files`, skip `0` |
| Frontend focused | `18/18 passed`, `3/3 files`, skip `0` |
| Guarded Playwright | `3 skipped`; attested disposable login/fixture verilmedi |
| Backend typecheck/build/lint | pass / pass / pass |
| Frontend build/lint | pass / pass |
| Prisma validate | pass |
| Fresh migration + idempotent deploy | `50` applied; second deploy `No pending migrations` |
| PostgreSQL runtime | PostgreSQL 16 + pgvector `0.8.2` |
| App DB role | `LOGIN=true`, `SUPERUSER=false`, `BYPASSRLS=false` |
| Raw SQL scope | `454` TS file, `68` callsite, `10` exemption, pass |
| Upsert scope | `454` TS file, `7` callsite, `0` exemption, pass |
| i18n strict parity | `2859` keys × 11 locale, missing/extra/empty `0` |
| i18n sector leak | pass |
| Exact-base scope gate | pass against `e40f137...` |
| Disposable cleanup | `companies=0`, `survey_findings=0`; container removed |

## Skip ve açık riskler

- Guarded E2E spec bilerek yalnız `E2E_ENABLE_COMPLIANCE_EVIDENCE=1` ve
  `E2E_DISPOSABLE_FIXTURE=NERYTH_DISPOSABLE_COMPLIANCE_EVIDENCE` ile çalışır.
  Bu checkpoint'te doğrulanmış disposable kullanıcı/survey/certificate fixture'ı
  olmadığı için `3/3` skip gerçektir; browser acceptance tamamlandı denemez.
- Approved malware scanner/provider bu task kapsamında kurulmadı. Yeni kanıtlar
  tarayıcı CLEAN sonucu yazana kadar güvenli biçimde kullanılamaz; bu operasyonel
  external gate kapatılmadan manual RAG/compliance evidence akışı end-to-end hazır değildir.
- Migration eski free-form evidence taşıyan `compliant` satırları bilinçli ve
  konservatif biçimde `not_assessed` yapar. Production öncesi backup üzerinde
  staging rehearsal ve etkilenen satır sayısı human-owner tarafından incelenmelidir.
- Yerel runtime Node `v24.6.0`; canonical CI Node `22.13` üzerinde birleşik final
  gate yeniden koşulmalıdır.
- Physical class/provider doğrulaması yapılmadı; ürün yalnız workflow/evidence
  takibi sunar ve formal class approval iddiası taşımaz.

## Human-owner sonraki kapısı

Task 32 commitleri product integration branch'e cherry-pick edildikten sonra
exact birleşik SHA üzerinde migration rehearsal çalıştırılmalı; onaylı malware
scanner'ın CLEAN/INFECTED/FAILED state writer sözleşmesi bağlanmalı ve attested
disposable browser fixture ile bu rapordaki 3 E2E test skip olmadan geçmelidir.

