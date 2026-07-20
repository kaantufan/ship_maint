# Neryth V8 Known Product Gaps

Bu dizin, V8 planlama başlamadan önce kullanıcı tarafından bildirilen ve mevcut kod üzerinde statik olarak incelenen ürün boşluklarını tutar. Kayıtlar birer implementasyon yetkisi değildir; G0 kapısı açılana ve daha sonra onaylı cycle planı oluşana kadar yalnız planlama girdisidir.

## Durum sözleşmesi

- `CODE_CONFIRMED`: Davranış veya sözleşme açığı mevcut koddan doğrudan gösterilmiştir.
- `RUNTIME_UNREPRODUCED`: Dar bir runtime testiyle henüz kırmızıya çevrilmemiştir.
- `ROOT_CAUSE_UNKNOWN`: Kullanıcı semptomunun kesin sebebi için gerekli canlı kanıt eksiktir.
- `DECISION_REQUIRED`: Çözüm ürün/domain kararı gerektirir; ajan kendi başına varsayamaz.
- `SHIP_BLOCKER`: İlgili çözüm, test ve rollback yolu olmadan G4/G5 geçemez.

## Kayıt

| ID | Başlık | Öncelik | Kesinleşen | Açık kanıt/karar | Ana sahip | Kapı |
|---|---|---:|---|---|---|---|
| `GAP-V8-001` | Seçili tesis içindeki varlık kapsamı | P0 | Fleet/Facilities yüzeyleri seçili `req.facility` yerine tenant-wide top-level tesisleri kullanıyor; cache ve tenant-client riskleri var | Kullanıcının “ufak tesis” ifadesi mevcut `System` mı, gerçek recursive location mı? Runtime red test | Adoption Workflow | G4 + G5 |
| `GAP-V8-002` | Davet e-postası teslim gerçeği ve spam yerleşimi | P0 | Davetler fire-and-forget; UI/API sağlayıcı sonucu olmadan “sent” diyebiliyor; durable delivery state yok | Spam mesajının ham başlığı, canlı sender/provider ayarı, DNS/auth ve provider event'i | Security/Delivery | G5 |

## Zorunlu kullanım

1. G1 cycle brief'i bu iki kaydın dosya hash'lerini ve mevcut durumlarını dondurur.
2. G3 current-product-truth envanteri statik bulguyu, runtime kanıtı ve kullanıcı gözlemini ayrı sınıflandırır.
3. İlgili Software Council sahipleri kayıtları kendi planlarına `REQ -> RFC -> TASK -> TEST -> METRIC` zinciriyle taşır.
4. Bir kayıt “uyarı metni eklendi” veya “filtre eklendi” gibi dar bir semptom düzeltmesiyle kapatılamaz; güvenlik, veri modeli, kullanıcı akışı, gözlemlenebilirlik ve rollback kabul kriterlerinin tamamı disposition alır.
5. Harici e-posta, DNS, mailbox, provider paneli, seed hesap veya production ayarı testi ayrıca açık kullanıcı onayı ister.

Detay planlar:

- `01-facility-local-assets-scope-plan.md`
- `02-email-deliverability-and-status-truth-plan.md`
