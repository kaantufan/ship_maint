# Plan ve Rapor Sınıflandırma Kuralları

**Snapshot tarihi:** 2026-08-19
**Kanonik snapshot:** `codex/program-closure-20260819@1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Canlı production:** `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` (2026-08-19 SSH readback)

## Otorite sırası

1. Canlı production markerı, API/container health ve exact release SHA.
2. Değişmemiş exact-SHA test/release receipt'leri.
3. `.v8/state.json`, `.conductor/state.json` ve güncel program state dosyaları.
4. Güncel uygulama planı ve buna bağlı kapanış raporu.
5. Tarihsel plan/raporlar ve checkbox işaretleri.

Bir alt katmandaki `PASS`, üst katmandaki güncel `BLOCKED` veya eksik kanıtı geçersiz kılamaz.

## Plan durumları

- **Completed:** Tüm checkbox'lar kapanmış veya exact runtime/release kanıtı planın hedefini doğrulamış.
- **In progress:** En az bir tamamlanmış ve en az bir açık adım var ya da uygulama kanıtı mevcut fakat plan kapanışı güncellenmemiş.
- **Not started:** Açık adımlar var, tamamlanmış adım yok; veya state dosyası uygulama yetkisinin verilmediğini söylüyor.
- **Status missing:** Plan/spec mevcut ama güvenilir kapanış, açık-adım veya supersession metadatası yok.
- **Historical:** `docs/archive/` altında ya da daha yeni bir plan/release tarafından açıkça supersede edilmiş.

## Rapor konuları

- **Release/production:** deploy, exact SHA, final gate, release evidence ve production verdict.
- **Security:** tenant/facility izolasyonu, auth, secret, dependency, raw SQL, privacy ve provider güvenliği.
- **Quality/testing:** test, coverage, smoke, QA, bug ve kullanıcı doğrulaması.
- **Product/UX:** ürün gereksinimleri, SRS/SDD, landing, UI/UX, tasarım, erişilebilirlik ve ürün kapsamı.
- **Market/commercial:** fiyatlandırma, pazar, rekabet, satış sunumu.
- **Operations/incidents:** backup, email deliverability, runtime, storage, origin, retention ve operasyon vakaları.
- **Historical:** arşiv altındaki eski sürüm kanıtları.

## Deduplikasyon sınırı

- Kanonik corpus: ana repo root belgeleri, `docs/`, `.superpowers/sdd/`, `reports/` ve `scripts/landing/preview-lab/PLAN.md`.
- Plan-benzeri dosya adları rapor kelimesi de taşısa önce plan kataloğuna girer; aynı kaynak plan ve rapor indekslerinde birlikte yer alamaz.
- Nested worktree'lerdeki aynı yollar tekrar kataloglanmaz; worktree registry'sinde kaynak olarak tutulur.
- Production OpenAI planı canlı release worktree'sinden kanonik çalışma hattına alınmış ve normal repo kaynağı olarak kataloglanmıştır.
- Bu düzen fiziksel taşıma yapmaz. Fiziksel taşıma ancak temiz docs branch, referans taraması ve link gate sonrasında kalan-iş planındaki görevle yapılabilir.
