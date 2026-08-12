# Zapier private beta runbook

Durum: `PARTIAL_REVIEW_REQUIRED`; marketplace publish çalıştırılmadı.

Connector yalnız Neryth external API key boundary'sini kullanır. API URL ve
key kullanıcı tarafından sağlanır; secret log/artifact içine yazılmaz. Trigger
aboneliği HMAC/webhook endpoint'ine, actions work-order external API'ye gider.

Private beta öncesi zorunlu açıklar:

- Action request'leri backend'in durable idempotency-key sözleşmesine bağlanıp
  aynı key için aynı sonucu döndürmelidir.
- Trigger event dedupe cursor/pagination sözleşmesi connector ve backend'de
  birlikte kanıtlanmalıdır.
- 429/5xx bounded retry ve validation 4xx no-retry davranışı gerçek sandbox'ta
  ölçülmelidir.
- Auth test tenantı, least-privilege scope ve PII/secret-redacted log kanıtı
  üretilmelidir.

Bu session `zapier push`, provider publish veya gerçek tenant mutation çalıştırmaz.
`contract.test.cjs` eksikleri bilinçli fail-closed review sinyalidir; `DONE`
veya marketplace-ready iddiası değildir.
