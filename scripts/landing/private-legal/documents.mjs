const evidenceRequests = (locale, items) => Object.freeze(items.map((item) => Object.freeze({
  topic: item[0],
  request: locale === 'tr' ? `Kanıt talebi: ${item[1]}` : `Evidence request: ${item[1]}`,
})));

function document({ id, locale, route, counterpart, title, summary, sections, requests }) {
  return Object.freeze({
    id,
    locale,
    route,
    counterpart,
    status: 'review-only-draft',
    title,
    summary,
    sections: Object.freeze(sections.map((section) => Object.freeze(section))),
    evidenceRequests: evidenceRequests(locale, requests),
  });
}

const tr = Object.freeze([
  document({
    id: 'privacy', locale: 'tr', route: '/tr/gizlilik/', counterpart: '/en/privacy/', title: 'Gizlilik bildirimi - inceleme taslağı',
    summary: 'Bu metin yayına hazır bir gizlilik bildirimi değildir; veri haritasının ve hukuki kararların tamamlanması için inceleme iskeletidir.',
    sections: [
      { heading: 'Kapsam ve veri sorumlusu', body: 'Veri sorumlusunun doğrulanmış ticari unvanı, iletişim kanalı ve uygulanabilir yargı alanı kanıtla doldurulmalıdır.' },
      { heading: 'Veri kategorileri ve amaçlar', body: 'Hesap, tesis, iş emri, denetim izi ve destek verileri gerçek veri haritası ile eşleştirilmelidir.' },
      { heading: 'Paylaşım, transfer ve saklama', body: 'Alıcılar, alt işleyenler, işleme bölgeleri, transfer mekanizması ve saklama süreleri onaylı kayıtlardan alınmalıdır.' },
      { heading: 'Haklar ve başvuru', body: 'İlgili kişi hakları, kimlik doğrulama adımları ve başvuru kanalı hukuk incelemesinden sonra kesinleştirilmelidir.' },
    ],
    requests: [
      ['Veri sorumlusu', 'Doğrulanmış tüzel kişi ve iletişim kaydını sağlayın.'],
      ['Hukuki sebepler', 'Her veri amacı için uygulanabilir hukuki sebebi eşleştirin.'],
      ['Transferler', 'Alıcı, bölge ve transfer yöntemi kayıtlarını sağlayın.'],
      ['Saklama', 'Kategori bazlı saklama ve silme takvimini onaylayın.'],
    ],
  }),
  document({
    id: 'terms', locale: 'tr', route: '/tr/kullanim-kosullari/', counterpart: '/en/terms/', title: 'Kullanım koşulları - inceleme taslağı',
    summary: 'Özel beta ilişkisinin ticari ve hukuki sınırları, sahip ve hukuk onayı gelmeden kamuya açık bir sözleşme olarak sunulamaz.',
    sections: [
      { heading: 'Özel beta kapsamı', body: 'Erişim koşulları, katılım uygunluğu, hizmet değişiklikleri ve beta geri bildirim süreci kararlaştırılmalıdır.' },
      { heading: 'Ücretler ve fesih', body: 'Ücretlendirme, vergiler, ödeme, yenileme ve fesih koşulları imzalı ticari modelle eşleştirilmelidir.' },
      { heading: 'Fikri mülkiyet ve müşteri verisi', body: 'Ürün hakları, müşteri verisi talimatları, yedek alma ve veri çıkarma sorumlulukları tanımlanmalıdır.' },
      { heading: 'AI sınırları ve sorumluluk', body: 'AI destekli çıktının insan kontrolü gerektirdiği, kullanım sınırları ve sorumluluk dağılımı hukuk tarafından onaylanmalıdır.' },
    ],
    requests: [
      ['Taraflar', 'Sözleşme taraflarını ve yetkili imzacı kaydını doğrulayın.'],
      ['Uygulanacak hukuk', 'Yetkili mahkeme ve uygulanacak hukuk kararını sağlayın.'],
      ['Sorumluluk', 'Garanti, tazminat ve sorumluluk sınırlarını onaylayın.'],
      ['Beta', 'Beta süreci, ücretler ve fesih operasyonunu kanıtlayın.'],
    ],
  }),
  document({
    id: 'cookies', locale: 'tr', route: '/tr/cerez-politikasi/', counterpart: '/en/cookies/', title: 'Çerez politikası - inceleme taslağı',
    summary: 'V1 landing çerez veya analiz aracı kullanmayacak şekilde planlanmıştır; yayın metni yalnız gerçek tarayıcı depolama envanterinden üretilmelidir.',
    sections: [
      { heading: 'Landing envanteri', body: 'Cookie, localStorage, sessionStorage, IndexedDB ve service worker kayıtları yayındaki build üzerinde tekrar ölçülmelidir.' },
      { heading: 'Uygulama sınırı', body: 'app.neryth.com ayrı bir ürün yüzeyidir; onun depolama kayıtları landing politikasına kanıtsız eklenmemelidir.' },
      { heading: 'Onay mekanizması', body: 'Zorunlu olmayan bir kayıt eklenirse amaç, süre, sağlayıcı ve onay gereksinimi hukuk tarafından değerlendirilmelidir.' },
    ],
    requests: [
      ['Cookie taraması', 'Yayın buildi için otomatik ve manuel tarama çıktısını sağlayın.'],
      ['Tarayıcı depolama', 'Tüm anahtar, amaç, sahip ve yaşam süresi envanterini sağlayın.'],
      ['Üçüncü taraflar', 'Runtime ağ isteklerinin sıfır olduğunu veya istisnaları kanıtlayın.'],
    ],
  }),
  document({
    id: 'security', locale: 'tr', route: '/tr/guvenlik/', counterpart: '/en/security/', title: 'Güvenlik açıklaması - inceleme taslağı',
    summary: 'Yayın metni yalnız kod ve operasyon kanıtı bulunan kontrolleri anlatmalıdır; sertifika, şifreleme standardı veya müdahale taahhüdü varsayılmamalıdır.',
    sections: [
      { heading: 'Erişim sınırları', body: 'Kod incelemesinde rol tabanlı yetkilendirme ile tenant ve tesis kapsam kontrollerinin kanıtları bağlanmalıdır.' },
      { heading: 'Uygulama kontrolleri', body: 'CSRF, CSP, hız sınırlama ve denetim kaydı davranışları test ve yapılandırma referanslarıyla doğrulanmalıdır.' },
      { heading: 'Operasyonel güvenlik', body: 'Şifreleme, anahtar yönetimi, yedekleme hedefleri, olay müdahalesi ve çalışma saatleri yalnız operasyon sahibi kanıtıyla eklenmelidir.' },
      { heading: 'Bağımsız güvence', body: 'Herhangi bir sertifika veya denetim ifadesi ancak geçerli kapsam ve rapor kanıtı ile yayınlanmalıdır.' },
    ],
    requests: [
      ['Kod kontrolleri', 'RBAC, tenant/tesis izolasyonu, CSRF, CSP, rate limit ve audit log testlerini bağlayın.'],
      ['Şifreleme', 'TLS, at-rest şifreleme ve anahtar yönetimi için geçerli yapılandırma kanıtını sağlayın.'],
      ['Operasyon', 'RPO, on-call ve ihlal bildirim kararlarını onaylayın.'],
      ['Güvence', 'SOC veya ISO gibi bir ifade için geçerli rapor ve kapsam kanıtını sağlayın.'],
    ],
  }),
  document({
    id: 'dpa', locale: 'tr', route: '/tr/dpa/', counterpart: '/en/dpa/', title: 'Veri işleme eki - inceleme taslağı',
    summary: 'Bu iskelet, gerçek müşteri veri akışı ve alt işleyen kayıtları doğrulanmadan bir veri işleme eki olarak kullanılamaz.',
    sections: [
      { heading: 'Talimat ve roller', body: 'Veri sorumlusu/veri işleyen rolleri, işleme konusu, süre, amaç ve veri kategorileri sözleşme kayıtlarıyla doldurulmalıdır.' },
      { heading: 'Alt işleyenler ve transferler', body: 'Alt işleyenlerin ticari unvanı, hizmeti, bölgesi ve transfer yöntemi güncel tedarikçi kaydından alınmalıdır.' },
      { heading: 'Silme ve iade', body: 'Sözleşme sonu iade, silme, yedeklerden düşme ve doğrulama süreci operasyon tarafından kanıtlanmalıdır.' },
      { heading: 'Teknik ve organizasyonel tedbirler', body: 'Kontrol listesi, sahip, kanıt ve gözden geçirme tarihi ile birlikte eklenmelidir.' },
    ],
    requests: [
      ['Alt işleyenler', 'Tedarikçi, hizmet, veri, bölge ve transfer yöntemi envanterini sağlayın.'],
      ['Silme', 'Aktif sistem ve yedekler için silme akışını ve sürelerini kanıtlayın.'],
      ['TOMs', 'Teknik ve organizasyonel tedbirleri sahip ve kanıtlarıyla onaylayın.'],
      ['Denetim', 'Müşteri denetimi ve bilgi talepleri için uygulanabilir süreci belirleyin.'],
    ],
  }),
]);

const en = Object.freeze([
  document({
    id: 'privacy', locale: 'en', route: '/en/privacy/', counterpart: '/tr/gizlilik/', title: 'Privacy notice - review draft',
    summary: 'This is not a publication-ready privacy notice. It is a review structure for completing the data map and legal decisions.',
    sections: [
      { heading: 'Scope and controller', body: 'The verified controller identity, contact channel, and applicable jurisdiction must be supplied from evidence.' },
      { heading: 'Data categories and purposes', body: 'Account, facility, work-order, audit-trail, and support data must be mapped to the actual processing inventory.' },
      { heading: 'Recipients, transfers, and retention', body: 'Recipients, subprocessors, processing regions, transfer method, and retention periods must come from approved records.' },
      { heading: 'Rights and requests', body: 'Data-subject rights, identity checks, and request channels must be finalized through legal review.' },
    ],
    requests: [
      ['Controller', 'Provide the verified legal entity and contact record.'],
      ['Legal basis', 'Map an applicable legal basis to each processing purpose.'],
      ['Transfers', 'Provide recipient, region, and transfer-method records.'],
      ['Retention', 'Approve the category-level retention and deletion schedule.'],
    ],
  }),
  document({
    id: 'terms', locale: 'en', route: '/en/terms/', counterpart: '/tr/kullanim-kosullari/', title: 'Terms of use - review draft',
    summary: 'The private-beta relationship cannot be presented as public terms until commercial and legal boundaries receive owner and legal approval.',
    sections: [
      { heading: 'Private beta scope', body: 'Access conditions, eligibility, service changes, and the beta feedback process must be decided.' },
      { heading: 'Fees and termination', body: 'Pricing, tax, payment, renewal, and termination terms must match the signed commercial model.' },
      { heading: 'IP and customer data', body: 'Product rights, customer-data instructions, backups, and export responsibilities must be defined.' },
      { heading: 'AI limits and liability', body: 'Human review of AI-assisted output, use restrictions, and allocation of responsibility require legal approval.' },
    ],
    requests: [
      ['Parties', 'Verify the contracting parties and authorized signatory record.'],
      ['Governing law', 'Provide the governing-law and competent-court decision.'],
      ['Liability', 'Approve warranty, indemnity, and liability limits.'],
      ['Beta', 'Evidence the beta process, fees, and termination operation.'],
    ],
  }),
  document({
    id: 'cookies', locale: 'en', route: '/en/cookies/', counterpart: '/tr/cerez-politikasi/', title: 'Cookie policy - review draft',
    summary: 'The V1 landing is planned without cookies or analytics; publication copy must be derived only from the actual browser-storage inventory.',
    sections: [
      { heading: 'Landing inventory', body: 'Cookies, localStorage, sessionStorage, IndexedDB, and service-worker records must be measured again on the release build.' },
      { heading: 'Application boundary', body: 'app.neryth.com is a separate product surface; its storage records must not be added to this landing policy without evidence.' },
      { heading: 'Consent mechanism', body: 'If a non-essential record is added, its purpose, duration, provider, and consent requirement must be legally assessed.' },
    ],
    requests: [
      ['Cookie scan', 'Provide automated and manual scan output for the release build.'],
      ['Browser storage', 'Provide every key, purpose, owner, and lifetime.'],
      ['Third parties', 'Evidence zero runtime network requests or document each exception.'],
    ],
  }),
  document({
    id: 'security', locale: 'en', route: '/en/security/', counterpart: '/tr/guvenlik/', title: 'Security statement - review draft',
    summary: 'Publication copy must describe only controls supported by code and operational evidence; no certification, encryption standard, or response commitment may be assumed.',
    sections: [
      { heading: 'Access boundaries', body: 'Evidence for role-based authorization and tenant/facility scope checks must be linked from the code review.' },
      { heading: 'Application controls', body: 'CSRF, CSP, rate limiting, and audit logging behavior must be verified with tests and configuration references.' },
      { heading: 'Operational security', body: 'Encryption, key management, backup targets, incident response, and service coverage may be added only with operations-owner evidence.' },
      { heading: 'Independent assurance', body: 'Any certification or audit statement requires current scope and report evidence.' },
    ],
    requests: [
      ['Code controls', 'Link RBAC, tenant/facility isolation, CSRF, CSP, rate-limit, and audit-log tests.'],
      ['Encryption', 'Provide current configuration evidence for TLS, encryption at rest, and key management.'],
      ['Operations', 'Approve RPO, on-call, and breach-notification decisions.'],
      ['Assurance', 'Provide a current report and scope before stating SOC or ISO status.'],
    ],
  }),
  document({
    id: 'dpa', locale: 'en', route: '/en/dpa/', counterpart: '/tr/dpa/', title: 'Data processing addendum - review draft',
    summary: 'This structure cannot be used as a data processing addendum until the actual customer-data flow and subprocessor records are verified.',
    sections: [
      { heading: 'Instructions and roles', body: 'Controller/processor roles, subject matter, duration, purpose, and data categories must be completed from contract records.' },
      { heading: 'Subprocessors and transfers', body: 'Each subprocessor legal name, service, region, and transfer method must come from the current vendor register.' },
      { heading: 'Deletion and return', body: 'End-of-contract return, active-system deletion, backup expiry, and verification must be evidenced by operations.' },
      { heading: 'Technical and organizational measures', body: 'The control list must include its owner, evidence, and review date.' },
    ],
    requests: [
      ['Subprocessors', 'Provide vendor, service, data, region, and transfer-method inventory.'],
      ['Deletion', 'Evidence deletion flow and timing for active systems and backups.'],
      ['TOMs', 'Approve technical and organizational measures with owners and evidence.'],
      ['Audit', 'Define the applicable customer-audit and information-request process.'],
    ],
  }),
]);

export const PRIVATE_LEGAL_DOCUMENTS = Object.freeze([...tr, ...en]);
