# E-postaları neryth.com'dan göndermek: sahibin yapacakları

Kod tarafı hazır: postalar `Neryth <noreply@neryth.com>` adresinden, Resend SMTP
üzerinden çıkacak şekilde belgelendi (`.env.production.example`, e-posta
bölümü). Aşağıdakiler kodun dışında, sırayla senin yapacağın işler.

## Sıra

1. **Alan adının Resend'de doğrulandığını kontrol et.** Resend panelinde
   Domains → `neryth.com` durumu "Verified" olmalı. DKIM kaydı
   (`resend._domainkey.neryth.com`) ve `send.neryth.com` için SPF/MX kayıtları
   yeşil görünmeli. Aynı sayfada açılma ve tıklama izleme (open/click
   tracking) kapalı olsun: tıklama izleme bağlantıları başka bir alan adına
   çevirir, bu da spam sinyalidir.
2. **Yalnızca gönderme yetkisi olan bir API anahtarı oluştur.** API Keys →
   yeni anahtar, izin "Sending access", alan adı `neryth.com` ile sınırlı.
   Anahtarı yalnızca sunucudaki `.env` dosyasına yaz; sohbete, belgeye ya da
   depoya koyma.
3. **SMTP bilgilerini panelden teyit et.** Host (yazıldığı tarihte
   `smtp.resend.com`), port (465 = baştan TLS, ya da 587 = STARTTLS) ve
   kullanıcı adı (yazıldığı tarihte `resend`). Parola, 2. adımdaki API
   anahtarıdır.
4. **Sunucuda `.env` değerlerini ayarla**, sonra backend ve worker'ı her
   zamanki dağıtım yoluyla yeniden başlat:
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` (465 için `true`, 587 için
     `false`), `SMTP_USER`, `SMTP_PASS` (API anahtarı)
   - `EMAIL_FROM=Neryth <noreply@neryth.com>`
   - `EMAIL_FROM_NAME=Neryth`
   - `EMAIL_REPLY_TO=support.neryth@gmail.com`
   - `EMAIL_ENVELOPE_FROM=` (boş bırak; Resend dönüş adresini
     `send.neryth.com` üzerinde kendisi koyar)
   - `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=default` olduğu gibi kalsın.

   Yeniden başlattıktan sonra backend günlüğünde "free-mail domain" uyarısı
   **olmamalı**. Varsa gönderen adresi hâlâ bir Gmail/Outlook adresidir.
5. **Her posta türünden birer test gönder**, bir Gmail ve bir Outlook
   adresine. Kendi kontrolündeki test kullanıcılarıyla:
   - davet (Erişim Yönetimi'nden kullanıcı davet et) ve e-posta doğrulama
     (kendi kendine kayıt açıksa kayıt ol);
   - şifre sıfırlama ("Şifremi unuttum");
   - e-posta değiştirme (yeni adrese onay, eski adrese bilgi);
   - şifre değişti; yeni cihaz girişi (başka bir tarayıcıdan giriş);
     cihaz kaldırma onayı;
   - geri bildirim bildirimi (Ayarlar → Geri bildirim) ve destek talebi
     bildirimi (operatör posta kutusuna gelir).
6. **Başlıkları kontrol et.** Gmail'de postayı aç → ⋮ → "Orijinali göster":
   `SPF: PASS`, `DKIM: 'PASS' with domain neryth.com`, `DMARC: 'PASS'`
   görmelisin. Outlook'ta "Mesaj ayrıntılarını görüntüle" ile
   `Authentication-Results` satırında `spf=pass`, `dkim=pass
   header.d=neryth.com`, `dmarc=pass` olmalı. Gönderen `Neryth
   <noreply@neryth.com>` görünmeli, bağlantılar `app.neryth.com` (operatör
   postalarında `admin.neryth.com`) adresine gitmeli.
7. **İlk postalar spam'e düşerse "Spam değil" olarak işaretle**, Gmail'de de
   Outlook'ta da. Yeni bir gönderen için bu ilk sinyaller önemlidir.
8. **Bir hafta DMARC raporlarını izle** (`sales@neryth.com` adresine gelir).
   Tüm kaynaklar geçiyorsa ve tanımadığın bir gönderen yoksa Cloudflare
   DNS'te `_dmarc.neryth.com` kaydındaki `p=none` değerini `p=quarantine`
   yap. Diğer alanlara dokunma. Değiştirmeden önce raporlarda sunucudaki
   izleme betiğinin (`scripts/monitor.sh`) `mail`/`sendmail` ile gönderdiği
   uyarı postalarının hangi From adresiyle çıktığına bak: bu postalar Resend
   üzerinden değil sunucunun kendi posta aracından gider. From adresi
   `neryth.com` ise ve SPF/DKIM geçmiyorsa `p=quarantine` sonrası bu uyarılar
   spam'e düşer ya da hiç gelmez; önce onları düzelt.
9. **Kök SPF kaydını olduğu gibi bırak:**
   `v=spf1 include:_spf.mx.cloudflare.net ~all`. Gönderim, dönüş adresi
   `send.neryth.com` olduğu için onun SPF kaydını kullanır; Resend'i kök
   kayda eklemen gerekmez.
10. **Testler temiz geçtikten sonra eski Gmail uygulama şifresini iptal et**
    (Google hesabı → Güvenlik → Uygulama şifreleri). Artık kullanılmıyor.

## Bilmen gerekenler

- **Kota.** Resend'in ücretsiz katmanının günde yaklaşık 100, ayda yaklaşık
  3.000 posta olduğu varsayıldı; güncel sınırı panelden kontrol et. Bu kota
  tek bir havuzdur: davetler, doğrulamalar, şifre sıfırlamalar, güvenlik
  bildirimleri, açılmışsa hatırlatma/satın alma postaları, operatör
  bildirimleri ve geri bildirim postaları hepsi aynı sınırdan düşer. Bir gün
  çok davet gönderilirse aynı gün şifre sıfırlama postası reddedilebilir.
  Kota dolunca sağlayıcının reddettiği şifre sıfırlama ve doğrulama postaları
  birkaç denemeden sonra kalıcı olarak düşer (kullanıcı yalnızca "posta
  kuyruğa alındı" mesajını görür). İzleme betiği artık son 24 saatte teslim
  edilemeyen her postayı uyarı olarak bildirir. Davetlerde durum Erişim
  Yönetimi'nde de görünür ve yeniden gönderilebilir.
- **Yeni cihaz girişi postası** artık yalnızca son 30 günde aynı tarayıcı
  ailesi ve işletim sistemiyle aynı ağdan (IPv4 /24, IPv6 /48) giriş
  yapılmamışsa gider; çıkış yapıp aynı tarayıcıdan, aynı ağdan yeniden
  girmek posta üretmez. Cihaz kaldırma, "her yerden çıkış", şifre
  değişikliği, hesabın kapatılması ya da çalınmış oturum anahtarının yeniden
  kullanılması geçmişi sıfırlar: ondan sonraki ilk giriş yine posta üretir.
  Bedeli: parolayı ele geçiren biri, kullanıcının son 30 gün içinde ve bu
  olaylardan sonra kullandığı ağda aynı tarayıcı/işletim sistemini
  kullanırsa uyarı gitmez.
- **Reply-To bir Gmail adresi.** `noreply@neryth.com` gönderenle birlikte
  ücretsiz posta Reply-To, spam filtreleri için hafif bir olumsuz sinyal.
  Cloudflare Email Routing ile `support@neryth.com` adresini bu kutuya
  yönlendirip `EMAIL_REPLY_TO` değerini ona çevirmek daha iyi.
- **Sunucu değişimi ve yönetim konsolu geçişi Resend'den sonra NO-GO olur.**
  `scripts/produce-admin-control-plane-runtime-acceptance.cjs` (satır 216) ve
  `scripts/verify-admin-control-plane-cutover-receipt.cjs` (satır 3883 ve
  4015) çalışma ortamında hâlâ `SMTP_HOST=smtp.gmail.com`, port 587,
  `SMTP_SECURE=false` bekliyor. Posta Resend'e geçtikten sonra yapılacak her
  sunucu değişimi ya da yönetim konsolu geçişinde bu kabul adımı reddeder.
  Betikler imzalı kurulum makbuzuyla kurulu olduğu için önce güncellenip
  yeniden kurulmaları gerekir; o zamana kadar bu işlemleri planlama.
