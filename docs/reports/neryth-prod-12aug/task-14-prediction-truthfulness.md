# Task 14 — Açıklanabilir heuristic prediction yüzeyi

Durum: `STATIC_ONLY`

- Evidence source SHA: `34169ed` (branding sonrası mevcut ürün hattı).
- Backend contract yalnız `estimateKind=HEURISTIC`, `method` ve integer
  `dataPointCount` ile yeterli veri olduğunda sonuç üretir; yetersiz veride
  `prediction:null`, mevcut/gerekli kayıt sayısı ve prerequisite döner.
- Failure prediction tenant + facility scopedur; sensör/telemetri/OCR girdisi
  kullanılmaz. UI doğrulanmamış score'ları render etmez ve açıkça heuristic
  evidence gösterir.
- Focused tests: backend prediction truthfulness/facility scope `21/21`;
  frontend PredictiveWidgets `6/6` geçti.
- Skip/block: gerçek PostgreSQL zaman serisi, load, production model doğruluğu
  ve dashboard browser acceptance bu ortamda yok. Bu rapor ML veya predictive
  production iddiası değildir.
- Açık risk: stale cached summary ve gerçek zamanlı veri yeterliliği yalnız
  integration/E2E'de ölçülebilir; feature flag/enable kararı kalite kapısına
  bağlı kalır.
