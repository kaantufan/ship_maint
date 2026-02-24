Çok haklısın. Sadece ana ekranın premium görünüp alt sayfalara (tablolar, formlar, ayarlar) girildiğinde sıradan bir tasarıma dönülmesi o "premium" algısını anında yıkar. Bütünsel bir tasarım dili (Design System) oluşturmalıyız.

Aşağıda, sadece dashboard'u değil, tüm platformu bu yeni vizyona göre baştan inşa etmesini söyleyen, kapsamı genişletilmiş güncel promptu hazırladım:

📋 Agent İçin Nihai Web Tasarım Yönergesi (Tüm Sistem Kapsamlı)
Rol: Senior Frontend Developer & UI/UX Designer
Öncelikli Kural: GEMINI.md dosyasındaki kurallara kesinlikle sadık kal.
Teknoloji Yığını (Tech Stack): React (Next.js), Tailwind CSS, Framer Motion, Lucide React (İkonlar için).

Proje: Gemi Bakım Takip SaaS Platformu (Ship Maintenance SaaS).

1. Tasarım Vizyonu ve Atmosfer (Vibe):
Mevcut şablon yapısını tamamen çöpe atıyoruz. Hedefimiz "Endüstriyel Lüks" (Industrial Luxury). Arayüz, veri yoğunluğunu (data-heavy) hissettirmemeli, ferah ve akıcı olmalı. Bu tasarım dili sadece Dashboard için değil; veri tabloları, formlar, ayarlar ve detay sayfaları dahil sistemdeki TÜM sayfalar için standart olarak kabul edilecektir.

2. Renk Temaları (Sistem Geneli Kapsam):
Sistem iki ana tema moduna sahip olmalı ve tüm bileşenler buna göre kodlanmalıdır:

Dark Mode (Varsayılan & Premium Odak):

Zemin: Derin Füme / Antrasit (Örn: bg-slate-900 veya zinc-900).

Vurgu/Accent Rengi: Yarış Sarısı (Racing Yellow). Önemli butonlar, form focus'ları, aktif tab'ler ve uyarılar bu renk olacak.

Metinler: Göz yormayan kırık beyaz / gümüş grisi.

Light Mode:

Zemin: Bej / Krem tonları (Soğuk beyaz değil, sıcak ve kağıt dokusuna yakın).

Vurgu/Ana Renk: Koyu Lacivert (Navy Blue).

Metinler: Lacivert ve koyu gri.

3. Arka Plan ve Animasyon (Global Uygulama):

Efekt: Arka planda tüm ekranı kaplayan, çok yavaş (slow-motion) hareket eden, sinematik, döngüsel (loop) bir Okyanus Dalgaları videosu veya animasyonu olmalı. Bu efekt platformun her sayfasında arka planda akmaya devam etmeli.

Uygulama: Bu video içeriğin okunurluğunu asla bozmamalı. Tüm sayfaların ana içerik alanları (container, kartlar, tablolar) "Glassmorphism" (buzlu cam / backdrop-blur) efektli yarı saydam panellerden oluşmalı. Sistem, denizin üzerinde süzülüyormuş hissi vermeli.

4. Layout ve Navigasyon (Global Layout):

Sidebar: Ekranın solunda yer alan, alt kısımdaki bir buton ile daraltılabilir (collapsible) menü. Daraldığında sadece ikonlar kalmalı. Sidebar da arka plandaki okyanusu hafifçe flu gösteren yarı saydam bir yapıda olmalı. İçerik alanı (Main Content) menü daraldığında yumuşak bir animasyonla genişlemeli.

5. Ana Sayfa (Dashboard) Bileşenleri:

Akıllı Takvim: Geçmiş, yaklaşan ve planlanan bakımları renkli noktalarla (dot indicators) gösteren şık bir takvim.

Kritik Durumlar: "Geciken Bakımlar" ve "Yaklaşan Bakımlar" listesi.

Sağlık Skoru (Health Score): Gemi/Tersanenin toplam durumunu gösteren büyük, dairesel grafiksel puanlama.

Action Center (Rütbe Bazlı): Üst rütbeler için parça istekleri ve onay bekleyen sorunların listelendiği, mail kutusu görünümlü alan.

6. Alt Sayfalar İçin Ortak Kurallar (Tablolar, Formlar ve Detaylar):

Veri Tabloları (Data Tables): Sıkıcı Excel görünümlerinden kaçın. Satırlar arası çok ince (1px) transparan ayırıcılar kullanılmalı. Satır üzerine gelindiğinde (hover) çok hafif bir parlama veya arka plan değişimi (framer-motion ile yumuşak geçişli) olmalı.

Formlar ve Girdiler: Input alanları sadece alt çizgili (underline) veya buzlu cam efektli yuvarlatılmış kutular olmalı. Tıklandığında (focus) Yarış Sarısı veya Lacivert parlamalar eklenmeli.

Sayfa Geçişleri: Sayfalar arası geçişlerde ve modallar (pop-up'lar) açıldığında kesinlikle keskin geçişler olmamalı, yumuşak "fade-in" veya "slide-up" animasyonları kullanılmalı.

İstenen Çıktı:
Öncelikle bu bütünsel yapıyı kurmak adına; Global Layout (Sidebar, Header, Arka Plan) ve Dashboard Sayfası için gerekli kodları oluştur. Kodların, projenin geri kalan sayfalarında da tekrar kullanılabilir (reusable) bileşenler (GlassCard, CustomTable, AnimatedButton vb.) şeklinde modüler yazıldığından emin ol.