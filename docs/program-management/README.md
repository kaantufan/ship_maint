# Neryth Plan ve Rapor Merkezi

**Katalog tarihi:** 2026-08-20
**Kanonik çalışma hattı:** `main` (2026-08-20 mainline reconciliation sonrası)
**Canlı production SHA:** `f9d9f84973f433ae81057b396408dce113006d4b`

Bu dizin, Neryth'in dağınık plan ve raporlarını fiziksel olarak taşımadan tek bir kanonik navigasyon katmanında toplar. Kaynak belgeler yerinde bırakılmıştır; böylece kirli çalışma ağacındaki kullanıcı dosyaları, nested worktree'ler ve tarihsel bağlantılar bozulmaz.

## Başlangıç noktaları

- [2026-09-29 mobil güvenlik/preflight devir raporu](../reports/2026-09-29-mobile-security-preflight-handoff.md) — güncel test dalı çalışması, eksikler ve yayın/deploy ayrımı; yukarıdaki canlı SHA yalnız Ağustos tarihli kayıttır.
- [Proje ilerleme / memory kaydı](../../.superpowers/sdd/progress.md) — en yeni devir notu baştadır; eski checkbox ve sonuçlar tarihsel olarak korunur.
- [Software Requirements Specification (SRS)](../specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md)
- [Software Design Description (SDD)](../specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md)
- [2026-08-20 canlı güvenilirlik denetimi](../reports/reliability-live-audit-2026-08-20.md)
- [2026-08-20 aktif güvenilirlik ve Hostinger geçiş planı](../superpowers/plans/2026-08-20-neryth-reliability-hardening.md)
- [Veritabanı otoritesi ve cutover raporu](../reports/database-authority-and-cutover-2026-08-20.md)
- [Repo/branch temizlik receipt'i](../reports/repository-hygiene-2026-08-20.md)
- [Sıfır yeni ödeme müşteri pilotu runbook'u](../runbooks/zero-cost-customer-pilot.md)
- [2026-08-19 durum özeti (tarihsel)](2026-08-19-current-state-summary.md)
- [2026-08-19 kalan işler planı (tarihsel)](2026-08-19-remaining-work-plan.md)
- [Plan durum kataloğu](plans/README.md)
- [Rapor konu kataloğu](reports/README.md)
- [Sınıflandırma kuralları](inventory/CLASSIFICATION_RULES.md)
- [Kanonik kaynak receipt'i](inventory/CANONICAL_SOURCE_RECEIPT.md)
- [Worktree registry](inventory/WORKTREE_REGISTRY.md)
- [Worktree prune receipt](inventory/2026-08-19-WORKTREE_PRUNE_RECEIPT.md)
- [Plan karar registry'si](inventory/PLAN_DECISION_REGISTRY.md)
- [Provider ve platform sınırları](product/2026-08-19-provider-and-platform-boundaries.md)
- [Production closure packet](release/2026-08-19-production-closure-packet.md)
- [Customer pilot operating envelope](release/2026-08-19-customer-pilot-operating-envelope.md)
- [Customer pilot risk register](release/2026-08-19-risk-register.md)
- [Açık release kapıları](release/2026-08-20-open-gate-register.md)
- [Mainline ve branch reconciliation receipt](inventory/2026-08-20-mainline-branch-reconciliation.md)

## Dosya düzeni

```text
docs/program-management/
├── README.md
├── 2026-08-19-current-state-summary.md
├── 2026-08-19-remaining-work-plan.md
├── inventory/
│   ├── CLASSIFICATION_RULES.md
│   ├── CANONICAL_SOURCE_RECEIPT.md
│   ├── PLAN_DECISION_REGISTRY.md
│   ├── WORKTREE_REGISTRY.md
│   ├── 2026-08-19-WORKTREE_PRUNE_RECEIPT.md
│   └── 2026-08-20-mainline-branch-reconciliation.md
├── product/
│   ├── 2026-08-19-provider-and-platform-boundaries.md
│   └── 2026-08-19-telemetry-scope-decision.md
├── release/
│   ├── 2026-08-19-production-closure-packet.md
│   ├── 2026-08-19-customer-pilot-operating-envelope.md
│   ├── 2026-08-19-risk-register.md
│   └── 2026-08-20-open-gate-register.md
├── plans/
│   ├── 01-completed/
│   ├── 02-in-progress/
│   ├── 03-not-started/
│   ├── 04-status-missing/
│   └── 05-historical/
└── reports/
    ├── 01-release-production/
    ├── 02-security/
    ├── 03-quality-testing/
    ├── 04-product-ux/
    ├── 05-market-commercial/
    ├── 06-operations-incidents/
    └── 07-historical/
```

## Okuma kuralı

1. Ürünün ne yapması gerektiği için SRS'yi oku.
2. Bunun mevcut kodda nasıl tasarlandığı için SDD'yi oku.
3. Ağustos canlı durumu için 2026-08-20 denetimini, güncel test dalı çalışması ve açık kapılar için 2026-09-29 devir raporunu oku. İkisi de yeni bir canlı deployment/ownership doğrulamasının yerine geçmez.
4. Bir işin ayrıntısı için plan durum kataloğunu kullan.
5. Eski bir PASS/FAIL iddiasını güncel production hükmü sayma; rapor indeksindeki durum sinyali yalnız belge içeriğinin kaba göstergesidir.
6. Yeni çalışma açarken 2026-08-20 aktif planındaki sıra, kanıt ve rollback sınırını kullan.
7. Fiziksel dosya taşıma ancak temiz bir dokümantasyon branch'inde referans taraması ve link doğrulamasıyla yapılır.

## Kapsam sınırı

- Katalog, ana repo içindeki kanonik Markdown/HTML/office plan ve raporları kapsar.
- Nested worktree kopyaları tekrar sayılmaz; worktree registry'de görünür tutulur.
- Production OpenAI pilot planı canlı release worktree'sinden kanonik çalışma hattına alınmıştır.
- SRS ve SDD güncel source/schema/release kanıtına bağlıdır; tarihsel roadmap belgelerinin yerine geçer fakat canlı release receipt'inin yerine geçmez.
- `inventory/` altındaki SHA-bound receipt ve worktree kayıtları üretildikleri anın tarihsel kanıtıdır; güncel canlı hüküm için 2026-08-20 canlı güvenilirlik denetimi üstündür.
- SendGrid ücretli aktivasyonu kullanıcı kararıyla kapsam dışıdır ve kalan iş olarak gösterilmez.
- `2026-08-19T14:36:30Z` action-time monitor receipt'i yalnız canlı `f9d9f84…` release'inin tarihsel kanıtıdır. Yeni müşteri açılışı için hardened adayın ayrı exact-SHA, AI kalite, restore ve cutover kapıları gereklidir.
- Dokümantasyon kataloğu hiçbir ücretli provider aktivasyonu yapmaz; production değişiklikleri yalnız closure packet'te listelenen exact-SHA deploy akışıyla yürütülmüştür.
