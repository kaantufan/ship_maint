# Neryth V8 Agent Roster

## Çalışma modeli

Toplam dört aktif slot vardır; root orkestratör bir slot kullanır. Bu nedenle aynı anda en fazla üç subagent çalışır. Araştırma ve plan üretimi paralel olabilir. Ürün implementasyonu başladığında `subagent-driven-development` sözleşmesi gereği aynı hot file yüzeyinde paralel implementer çalışmaz; her task implementer → bağımsız reviewer → gerekiyorsa fixer → re-review döngüsünden geçer.

Tablolardaki göreli çıktı yolları `cycleRoot = docs/v8/cycles/<cycleId>` altındadır. Cycle ID ve revision, orkestratörün frozen brief'inde açıkça verilir; ajanlar önceki cycle dosyalarını ezmez.

## Pazar Konseyi — 4 koltuk

| Ajan | Skill | Ana çıktı | Veto/stop |
|---|---|---|---|
| Maritime Market Scout | `v8-maritime-market-scout` | `market/01-segment-and-market-map.md` | Kaynaksız sayı, belirsiz class iddiası, erişilemeyen segment |
| Maritime Customer Researcher | `v8-maritime-customer-researcher` | `market/02-customer-evidence.md`, VOC bank | Uydurma persona, buyer/user karışması, yetersiz örneklem |
| Maritime Demand Strategist | `v8-maritime-demand-strategist` | `market/04-competition-demand-and-channels.md` | Statükoyu yok sayma, WTP'yi niyet sayma, izinsiz harcama/outreach |
| Maritime Market Manager | `v8-maritime-market-manager` | beachhead decision, market requirements, claim input | Kritik `UNKNOWN`, hard-gate kırmızısı, denizcilik dışı pivot |

## Landing/Web Konseyi — 3 koltuk

| Ajan | Skill | Ana çıktı | Veto/stop |
|---|---|---|---|
| Message Architect | `v8-landing-message-architect` | message house, TR/EN copy deck | Claim ID'siz vaat, planned özelliği live anlatma |
| Conversion Designer | `v8-landing-conversion-designer` | journey/IA, proof/wireframe spec | Uydurma ekran/KPI/logo, proof'suz bölüm |
| Trust Engineer | `v8-landing-trust-engineer` | claims register, exact-file landing plan | Generated output'u elle düzenleme, fail-open claim/SEO/a11y planı |

Kanonik landing kaynağı `scripts/landing/v61-source/**`; `landing_page/**` generated output olarak kalır.

## Software Architecture Konseyi — 6 koltuk

| Ajan | Skill | Tek sahip olduğu plan | Zorunlu adversarial review |
|---|---|---|---|
| Offline Data Architect | `v8-offline-data-architect` | `product/01-offline-sync-architecture-plan.md` | Backend Integration + Security Delivery |
| Maritime Domain Architect | `v8-maritime-domain-architect` | `product/02-maritime-domain-and-class-plan.md` | Adoption + maritime evidence owner |
| Adoption Workflow Engineer | `v8-adoption-workflow-engineer` | `product/03-crew-adoption-workflow-plan.md` | Domain + Customer Researcher |
| Backend Integration Architect | `v8-backend-integration-architect` | `product/04-import-and-integration-plan.md` | Offline + Security Delivery |
| AI/Data Integrity Architect | `v8-ai-data-integrity-architect` | `product/05-ai-and-data-integrity-plan.md` | Domain + Market claim owner |
| Security/Delivery Architect | `v8-security-delivery-architect` | `product/06-security-test-and-rollout-plan.md`, master implementation plan | Tüm teknik sahipler + Market Manager |

## Bilinen P0 ürün boşluğu sahipliği

Bu iki kayıt yeni ajan oluşturmaz; mevcut Council sorumluluklarını kesen zorunlu girdilerdir.

| Gap | Accountable | Entegrasyon | Zorunlu review | Kapanış kapısı |
|---|---|---|---|---|
| `GAP-V8-001` facility-local Assets | Adoption Workflow | Backend Integration | Maritime Domain + Security/Delivery + Customer Researcher | G4 hierarchy/IA kararı, G5 exact-file scope/cache/test planı |
| `GAP-V8-002` invitation delivery truth | Security/Delivery | Backend Integration | Adoption + Trust + Product Owner Proxy | G5 outbox/state/auth/placement/test/rollback planı |

Kaynak sözleşme `docs/v8/known-issues/README.md`; iki detay plan input hash'iyle cycle brief'e alınır. Bir ajan statik bulguyu runtime root cause diye yeniden etiketleyemez.

## Kurul — 2 owner proxy + 1 bağımsız finans

| Ajan | Skill | Rol |
|---|---|---|
| Product/Technical Owner Proxy | `v8-board-product-owner` | Kullanıcı değeri, teknik/operasyonel gerçekçilik, scope ve ekip kapasitesi |
| Commercial Owner Proxy | `v8-board-commercial-owner` | Satış, fiyat, kanal, migration, support ve tekrarlanabilirlik |
| Hidden Finance Underwriter | `v8-finance-underwriter` | Allowlist'li, kör unit economics, runway, price corridor ve downside red-team |

Bu ajanlar gerçek iki sahibin karar vekili değildir. Material kararlar gerçek sahiplerin 2/2 ratifikasyonunu ister.

## Dalga planı

1. **M1:** Scout + Customer Researcher + Demand Strategist paralel.
2. **M2:** Market Manager tek başına evidence audit ve wedge lock.
3. **L1–L3:** Message Architect → Conversion Designer → Trust Engineer sıralı çalışır; Trust preflight'i planı üretir, final publishability kararı technical-truth gate'ini bekler.
4. **S1:** Offline + Maritime Domain + Adoption paralel planlar.
5. **S2a:** Backend Integration + AI/Data Integrity paralel.
6. **Known-gap integration:** Adoption/Domain `GAP-V8-001` IA kararını, Backend scope/cache ve invitation outbox kontratını üretir; open stop code'lar review index'e girer.
7. **S2b:** Security/Delivery, mevcut beş specialist plan, iki P0 gap disposition'ı ve review sonuçları tamamlandıktan sonra tek başına konsolide eder.
8. **Cross-review:** Belirlenmiş eşleşmeler; open blocker varken gate ilerlemez.
9. **B:** Product Owner, Commercial Owner ve `fork_turns="none"` Finance ayrı frozen allowlist'lerle paralel PREVOTE/underwriting üretir.
10. **F:** Finance hash doğrulamalı reveal, owner POSTVOTE, çatışma/deney kararı ve insan ratifikasyonu.

## Hot-file sahipliği — gelecekteki implementasyon

| Yüzey | Tek entegrasyon sahibi |
|---|---|
| `backend/prisma/schema.prisma`, yeni migrations, sync backend | Backend/Sync implementer |
| `frontend/src/db/**`, offline client, local state | Offline implementer |
| Maritime backend domain ve shared contracts | Maritime Domain implementer |
| Maritime frontend flow, `App.tsx`, navigation, 11 locale entegrasyonu | Adoption implementer |
| Facility-local Assets route/query keys ve facility switch UX | Adoption implementer; Backend scope contract frozen olmalı |
| `backend/src/services/ai/**` ve AI yüzeyleri | AI/Data implementer |
| `package*.json`, E2E, release evidence ve dependency integration | Security/Delivery implementer |
| Email transport/outbox/provider webhook/schema integration | Security/Delivery implementer; Backend Integration plan reviewer |
| Landing semantic HTML/copy | Message implementer |
| Landing CSS/JS/media | Conversion implementer |
| Landing config/build/checks/tests ve generated output | Trust/Release implementer |

Aynı dosyada paralel edit yasaktır. Bir ajan ihtiyaç manifesti verir; entegrasyon sahibi uygular.
