# Neryth depo, dokümantasyon ve katalog yenileme raporu

Tarih: **23 Ekim 2026**, Asia/Famagusta. Kapsam: dokümanlar, keşif/katalog aracı, güvenlik raporlarının korunması ve onaylı sınırlı temizlik. Durum: **dokümantasyon ve onaylı yedi öğelik temizlik tamamlandı**.

## Yapılanlar

| Dosya/alan | Değişiklik ve amaç |
|---|---|
| [README](../../README.md), [START_HERE](../../START_HERE.md) | Ürün/kaynak haritası, güncel okuma sırası, kurulum sınırı ve güvenlik durumuna bağlantılar |
| [AGENTS](../../AGENTS.md) | Provider bağımsız çalışma sözleşmesi; tenant/facility/RBAC, bulut dosyaları, kalite ve prod/silme sınırları |
| [CLAUDE](../../CLAUDE.md) | Eski V7.2 anlatısı yerine ortak sözleşmeye yönlenen kısa provider uyarlaması |
| [MEMORY](../../MEMORY.md), [handoff](../current/HANDOFF.md) | Başka provider ile devam etmek için kararlar, kaynak kimliği, açık işler ve durma kuralları |
| [Doküman merkezi](../README.md), [current](../current/PROJECT_STATE.md) | Güncel durum, mimari, geliştirme, dosya düzeni ve kaynak modül haritası |
| [Güvenlik indeksi](../security/README.md) | OpenChamber raporu, bildirim/doğrulama ayrımı ve Ekim yayın güvenlik sınırları |
| [OpenChamber raporu](../security/2026-10-10-openchamber-security-report.redacted.md) | Kayıp geçici dosya exact yazma kaydından kurtarıldı; kişisel/credential satırları redakte edildi |
| [Provenance](../security/2026-10-10-openchamber-provenance.json) | Özgün hash, boyut, satır, zaman, kaynak kayıt kimliği ve redaksiyon kaydı |
| [Ekim 4 özeti](../security/2026-10-04-release-security-snapshot.md), [kanıt kaynakları](../security/external-evidence.json) | Audit/CI/ilk hata özetleri ve özel operasyon raporunun yalnız hash/yol referansı |
| [Katalog](../catalog/DOCUMENT_CATALOG.md), [JSON](../catalog/documents.json), [politika](../catalog/README.md) | Yaş, kaynak tarihi, içeriğin erişilebilirliği ve uygulanabilirlik ayrı alanlar |
| [Kaynak haritası](../current/MODULE_MAP.md), [JSON](../catalog/source-map.json) | 24 kaynak alanında dosya yolu/sayısı/erişilebilirlik; test çalıştırma veya özellik kanıtı değildir |
| [Katalog aracı](../../scripts/docs_catalog.py), [testleri](../../scripts/docs_catalog_test.py) | Bulut içeriğini okumayan, sınırlı kapsamlı katalog üretimi ve drift/link denetimi |
| [Değişiklik kaydı](../catalog/change-ledger.json), [başlangıç durumu](../catalog/initial-state.json) | Güncelleme/arşivleme/koruma işlemlerinin ve önceki staged işin kaydı |
| [Temizlik teklifi](../catalog/cleanup-proposal.json), [silme makbuzu](../catalog/cleanup-execution.json) | Onaylanan manifest değişmeden korundu; 7 silindi / 0 atlandı / 0 hata, tek kullanımlık işlem kaydı |

Kullanıcının açık hafıza güncelleme isteği doğrultusunda `/Users/kaantufan/.codex/memories/extensions/ad_hoc/notes/2026-10-23-neryth-provider-independent-documentation.md` eklendi. Provider'ın ana hafıza registry dosyaları değiştirilmedi.

## Güncellik düzeltmeleri

- Hosting bilgisi güncel rehberlerde **Hostinger** olarak düzeltildi; eski DataHost bağlantı talimatları aktif rehberlerden çıkarıldı. Yeni host/IP/alias uydurulmadı ve sunucuya bağlanılmadı.
- Ana kurtarma checkout'u ile ayrı native aday açıkça ayrıldı. Ana HEAD `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`; native aday `2018e58c93a7919e5147c40bc1abaa1bc5643ca4`.
- Eski “tek baseline migration”, “60 model”, “2213 key”, tüm auditlerin kapalı olduğu ve eski CI listesi gibi ifadeler güncel sözleşmeden çıkarıldı. Ana migration metadata'sında 45 dizin var; adayın 75 migration/110 model bilgisi ana kaynağa taşınmadı. Ana schema/i18n/CI içerikleri bulutta olduğu için sayı/sonuç icat edilmedi.
- Ana `install:all` mevcut olmayan `promotional-site` hedefini içeriyor. Manifest değiştirilmedi; README geçerli paketleri açıkça kuran komutları ve mevcut kusuru belgeliyor.
- Eski indekslerdeki durumlar otomatik “tamamlandı” yapılmadı. Dosyanın yeni mtime'ı veya eski tarihli olması tek başına güncellik/silinebilirlik sayılmıyor.

## OpenChamber ve güvenlik kanıtı

Son bulunan OpenChamber raporu 9–10 Ekim tarihli; yazma artifact kaydı 10 Ekim 16:14’te oluşturulup 16:15’te güncellendi; gerçek write tool 16:15:09.830–16:15:09.846 yerel saatte çalıştı. Oturumun 14 Ekim güncellenmiş olması yeni bir audit tarihi sayılmadı. `/tmp/neryth_hack/SECURITY_REPORT.md` yoktu; yalnız ilgili exact OpenCode write artifact'i salt okunur alındı.

Özgün rapor 8.112 byte/95 satır; SHA-256 `bb91371f59353285fca2c36f752a5886992a8bccdd14c19e048c269489695f53`. 64 ve 66. satırlar tamamen redakte edildi. Ham cookie/credential/browser dosyaları veya özel operasyon bilgileri repoya kopyalanmadı.

Raporun 4 yüksek/8 orta/7 düşük olmak üzere 19 iddiası **REPORTED_UNTRIAGED** olarak korundu. Tam tested SHA yok; authenticated tenant/facility/RBAC kontrolleri plan olarak açık. Black-box NestJS çıkarımı kaynak mimarisindeki Express ile çelişiyor. Public anahtar/DSN, locale dosyası veya double-submit CSRF cookie erişilebilirliği tek başına güvenlik açığı olarak onaylanmadı. Bu görevde yeni test veya güvenlik düzeltmesi yapılmadı.

4 Ekim exact-aday kanıtında 53 aggregate HIGH/47 production HIGH, mobile audit FAIL, CI FAILURE, Build/Docker SKIPPED ve **NO_GO_OPEN_GATES** korunuyor. Eski başka SHA'ya ait 52 HIGH sayısı bunun yerine geçirilmedi. Yerel test/build/prova kanıtı CI skip'i, fiziksel cihazı, provider'ı, store'u veya prod kapısını kapatmıyor. İlk collector FAIL belgesi değiştirilmeden içeri alındı.

## Dosya düzeni ve arşivleme

[Arşiv dizini](../archive/2026-10-23-entrypoints/README.md) dört özgün giriş belgesini korur:

- README ve START_HERE bulut placeholder'ları içerikleri açılmadan taşındı; device/inode/size/flags/mtime kimliği korundu. Yeni yerel giriş belgeleri yazıldı. Dar kapsamlı README indirme denemeleri içerik sağlamamıştı.
- AGENTS ve CLAUDE yerel içerikleri byte-byte kopyalandı; hash'leri başlangıç kaydıyla bağlı.
- Arşiv dosyaları `.original.md` adını kullanır; eski AGENTS'in alt dizinde yeni talimat kaynağı gibi algılanması önlenir.
- Kaynak kod, infrastructure, migration, mevcut plan/rapor yolları, worktree, backup, evidence, credential ve teslimat klasörleri taşınmadı/silinmedi. Mevcut plan bağlantıları korunuyor.

Dokümantasyon/temizlik teslimi sırasında ana Git index'inde önceden stage edilmiş 31 yol korunmuştu; o aşamada commit/push/reset/clean uygulanmadı. Kullanıcının sonraki açık “her şeyi commitle ve pushla” isteği, bekleyen sürümlenebilir değişikliklerin aynı dala commit edilip GitHub'a gönderilmesini ayrıca yetkilendirdi. Güncel yayın kimliği Git commit ve remote ref üzerinden doğrulanmalıdır. Tam çalışma ağacı içeriği bulut dosyaları yüzünden doğrulanamadı ve “clean” denmedi.

## Onaylı fiziksel silme sonucu

Kullanıcının **“Bu 7 öğeyi silmeyi onaylıyorum”** yanıtı üzerine yalnız aşağıdaki batch uygulandı. Onaylı manifest SHA-256: `d5608f328f81aadde32defa4a9e13c07d1d32cdb6f714c50200c1609d06962ba`.

| Silinen nesne | Gerekçe | Sonuç |
|---|---|---|
| `.DS_Store` | Finder metadata, 22.532 byte | DELETED |
| `docs/.DS_Store` | Finder metadata, 10.244 byte | DELETED |
| `landing_page 2/` | Boş, tracked olmayan kopya isimli klasör | DELETED |
| `landing_page 3/` | Boş, tracked olmayan kopya isimli klasör | DELETED |
| `landing_page 4/` | Boş, tracked olmayan kopya isimli klasör | DELETED |
| `landing_page 5/` | Boş, tracked olmayan kopya isimli klasör | DELETED |
| `landing_page 7/` | Boş, tracked olmayan kopya isimli klasör | DELETED |

**Sonuç: 7 silindi / 0 atlandı / 0 hata.** İki normal dosyanın toplam içerik boyutu 32.776 byte; bu ölçü diskteki/APFS boş alan kazancı olarak sunulmaz.

İşlemden hemen önce manifest hash'i, path/device/inode/type/flags/mtime/size, iki dosyanın SHA-256'sı, klasör boşluğu, tracked-path çakışması, korunan yol çakışması ve her hedefin açık dosya durumu doğrulandı. `lsof` her hedef için eşleşme/uyarı vermedi. Silme yalnız descriptor-anchored `O_NOFOLLOW` erişimiyle, iki `unlink` ve beş `rmdir` olarak uygulandı; recursive silme yapılmadı.

[İşlem makbuzu](../catalog/cleanup-execution.json) onayı, her hedefin sonucunu, işlem öncesi/sonrası Git hash'lerini ve tekrar çalıştırma yasağını içerir. Özgün [teklif dosyası](../catalog/cleanup-proposal.json) byte-byte aynı bırakıldı; içindeki eski `PENDING` alanı teklifin üretildiği ana aittir, güncel işlem durumu makbuzda **COMPLETED**'dır. Bu manifest tekrar kullanılmaz; aynı isimde sonradan oluşan Finder dosyaları yeni onay olmadan silinmez.

`landing_page 6`, staging klasörü, kaynak/iş ağacı, eski güvenlik raporları, backup, evidence, credential, teslimatlar ve bulut dosyaları silme kapsamına eklenmedi. Git index'i ve önceki 31 staged değişiklik işlem öncesi/sonrası aynı kaldı.

## Doğrulama ve sınırlar

Kesin sonuçlar [doğrulama makbuzuna](../catalog/validation.json) kaydedilir. Belge kontrolü başarılı olsa bile uygulama doğrulaması yerine geçmez.

| Kontrol | Sonuç ve kapsam |
|---|---|
| Katalog regression testleri | **25/25 PASS**; izole geçici fixture'lar, bulut/symlink okuma yasağı, drift ve bağlantı hataları |
| Python syntax | **PASS**; iki katalog Python dosyası |
| Katalog üretimi ve kontrolü | **PASS**; 424 belge, güncel Markdown yerel dosya yolları doğrulandı |
| Belge durumu | 16 güncel rehber, 68 tarihsel snapshot, 19 superseded rehber, 2 rapor/provenance untriaged kaydı, 319 gözden geçirilmemiş kayıt |
| Belge erişilebilirliği | 155 resident, 269 dataless; provider yapılandırma ağaçları yalnız metadata kapsamındadır |
| Git index ve önceki staged liste | **PASS**; başlangıç/final byte hash'leri aynı, 31 önceki staged yol korundu |
| Mevcut tracked metadata | **PASS**; amaçlı değişen dört giriş belgesi dışında 2.176 kayıt boyut/flags/device/inode/mtime düzeyinde aynı |
| Dört özgün giriş belgesi | **PASS**; iki placeholder kimliği ve iki resident içerik hash'i korundu |
| OpenChamber ithali | **PASS**; özgün/published hash ve iki hassas satırın yokluğu doğrulandı; iddialar untriaged kaldı |
| Audit/CI/ilk hata kaynakları | **PASS**; beş external source hash'i, üç exact kopya doğrulandı; FAIL/skipped kararları değişmedi |
| Bağımsız doküman/güvenlik import review | Ana shared exports iddiası daraltıldı; artifact kayıt zamanı ile gerçek write tool zamanı ayrıldı; kaçmış credential/PII saptanmadı |
| Uygulama build/test/lint/i18n/scope gate'leri | **NOT_RUN / BLOCKED_PREREQUISITES**; bu belge işinde çalıştırılmadı, ana backend/root bağımlılıkları eksik ve gerekli kaynaklar dataless |
| Fiziksel silme | **COMPLETED**; 7 silindi / 0 atlandı / 0 hata, onaylı manifest korunuyor |

İlk katalog üretimi, supersession hedefi olarak henüz üretilmemiş katalog dosyasını gösterdiği için FAIL verdi. Hedef kalıcı katalog portalına düzeltildi ve gerçek katalog kontrolü geçti; [ilk hata kaydı](../catalog/validation-first-fail.json) saklandı. Gate veya koruma gevşetilmedi.

Yerel link denetimi dosya yollarının varlığını/symlink sınırını doğrular; dış URL erişilebilirliği veya Markdown fragment anchor'larını doğrulamaz. Metadata eşitliği, okunamayan kaynak byte'larının çalıştığına dair kanıt değildir. Katalog tüm diskin veya her nested worktree'nin tam envanteri değildir.

Ana backend manifesti/bootstrap/scope betikleri dataless, root/backend node_modules yok; uygulama kapılarına PASS yazılmadı. Adayın sonuçları ana checkout'a ödünç alınmadı. Canlı prod, remote branch/PR, güncel dependency registry/advisory, fiziksel cihaz, gerçek hesap/provider, imzalama/store durumu yeniden sorgulanmadı. Tarihli ithal kanıtlar o tarihteki kapsamıyla geçerlidir.

## Devam

Onaylı temizlik tamamlandı; aynı manifest tekrar çalıştırılmaz. Yeni bir silme batch'i yeni envanter ve onay gerektirir. Runtime işine geçilecekse hedef checkout seçilir, gerekli bulut kaynakları yerelde hazırlanır ve o kaynağın kendi kalite/güvenlik/yayın kapıları çalıştırılır. Sonraki provider [handoff](../current/HANDOFF.md) ile başlayıp yeni kanıtları doğru tarih/SHA/kapsamla kaydetmelidir.
