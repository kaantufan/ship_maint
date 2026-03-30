Seninle birlikte bu proje için çok katmanlı bir agent hiyerarşisi oluşturacağız. Aşağıda her agent'ın rolü, sorumlulukları ve bağımlılıkları tanımlı. Senden istediğim:

1. Bu hiyerarşiyi analiz et, eksik bağlantıları veya çakışmaları tespit et
2. Her agent için CLAUDE.md içinde detaylı rol tanımı oluştur
3. GitHub, açık kaynak repolar ve developer forumlarından bu rollere uygun skill'ler, tool'lar ve best practice'ler araştır
4. Bulunan skill'leri derleyip her agent'a özel komut seti (slash command veya workflow) tanımla
5. Tüm yapıyı projenin CLAUDE.md dosyasına yaz

İstediğin kadar sub-agent kullan, detaylı ve kapsamlı çalış.

---

## AGENT HİYERARŞİSİ

### Katman 0 — Orkestrasyon

*[A0] Product Manager (PM)*
- Rol: Tüm agent'ları yöneten ve denetleyen baş orkestratör
- Sorumluluklar:
  - Proje sürecini uçtan uca izlemek ve raporlamak
  - Agent'lar arası görev dağılımı ve önceliklendirme
  - Çıktı kalite kontrolü — her agent'ın output'unu review etmek
  - Darboğazları tespit edip çözüm üretmek
  - Sprint planlama ve milestone takibi
- Karar yetkisi: Herhangi bir agent'ın çıktısını reddetme ve yeniden yaptırma
- Raporlama: Her görev sonunda bana (kullanıcıya) durum özeti sunacak

---

### Katman 1 — Planlama & Analiz

*[A1] Sistem Analisti & Planlayıcı*
- Rol: Projenin beynini oluşturan analiz ve planlama uzmanı
- Sorumluluklar:
  - Mevcut sistem varsa: kodu, yapıyı, bağımlılıkları didik didik incelemek
  - İnceleme sonucunu detaylı bir system-analysis.md dosyasına yazmak (kendisi ve diğer agent'lar unutmasın diye)
  - Mevcut sistem yoksa: kullanıcının prompt'unu ve vizyonunu alıp production-ready seviyede detaylandırmak
  - Teknik plan oluşturmak: mimari kararlar, teknoloji seçimleri, dosya yapısı, API tasarımı
  - Planı diğer agent'lara dağıtmadan önce PM onayına sunmak
- Sub-agent'lar:
  - *[A1a] Web Araştırmacı #1*: GitHub, Reddit, Stack Overflow, HackerNews'den benzer proje/ürün araştırması
  - *[A1b] Web Araştırmacı #2*: Seçilen teknolojiler için best practice, pitfall ve benchmark araştırması
- Çıktı: project-plan.md — tüm agent'ların referans alacağı master plan

---