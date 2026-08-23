const approval = Object.freeze({
  owner: 'Kaan Tufan',
  reviewedBy: 'Kaan Tufan, Neryth operator',
  approvedAt: '2026-08-23',
  effectiveDate: '2026-08-23',
  version: '2026.08.23',
  operator: Object.freeze({
    name: 'Kaan Tufan',
    tradingName: 'Neryth',
    country: 'Türkiye',
  }),
  contact: 'support.neryth@gmail.com',
});

function document(id, title, navLabel, description, evidence, sections) {
  return Object.freeze({
    id,
    locale: 'en',
    title,
    navLabel,
    description,
    ...approval,
    evidence: Object.freeze(evidence),
    sections: Object.freeze(sections.map((section) => Object.freeze({
      ...section,
      body: Object.freeze(section.body),
    }))),
  });
}

export const EN_LEGAL_DOCUMENTS = Object.freeze([
  document(
    'privacy',
    'Privacy Notice',
    'Privacy',
    'How Neryth handles personal data for the website, evaluation, product, and support.',
    ['operator-approval-2026-08-23', 'registration-data-map-2026-08-23', 'security-boundary-review-2026-08-23'],
    [
      { heading: 'Who is responsible', body: ['Kaan Tufan operates Neryth from Türkiye and is responsible for the personal data described in this notice. Questions and requests can be sent to support.neryth@gmail.com.'] },
      { heading: 'Data we handle', body: ['We may handle your name, business email address, organisation and workspace details, account status, support messages, product activity, device and network security signals, and records needed to operate the service.', 'Passwords are not stored as readable text. Payment information is not collected by Neryth while paid checkout is disabled.'] },
      { heading: 'Why we use data', body: ['We use data to take steps requested before an agreement, provide and secure the evaluation, manage accounts, answer support, prevent abuse, maintain operational records, comply with law, and improve product reliability.', 'Marketing messages require separate consent and can be stopped without affecting the service.'] },
      { heading: 'Service providers and transfers', body: ['We use carefully selected providers for hosting, security, email delivery, protected storage, support, and optional assisted features. They receive only the data needed for their role and are bound by written terms.', 'Data may be processed outside your country. Where required, we use an appropriate transfer mechanism and assess the relevant safeguards. The current provider register is available through the contact address.'] },
      { heading: 'Retention', body: ['Account, security, support, and operational records are retained only for a defined business, security, contractual, or legal purpose. Evaluation data is not promised to remain available after expiry. Backup copies rotate under a bounded schedule and are not used as an archive service.'] },
      { heading: 'Your choices and rights', body: ['Depending on applicable law, you may ask for access, correction, deletion, restriction, objection, portability, or withdrawal of consent. We may need to verify identity and preserve records required for security or law.', 'You may complain to the competent data protection authority. Contact us first if you want us to investigate an issue.'] },
      { heading: 'Business users and changes', body: ['Neryth is offered for authorised business use. It is not directed to children. Material changes will receive a new version and effective date on this page.'] },
    ],
  ),
  document(
    'terms',
    'Evaluation Terms of Use',
    'Terms',
    'The rules that apply to the Neryth business evaluation and website.',
    ['operator-approval-2026-08-23', 'evaluation-offer-contract-2026-08-23', 'commercial-governance-2026-08-23'],
    [
      { heading: 'Operator and scope', body: ['These terms govern business use of the Neryth website and no-card evaluation operated by Kaan Tufan under the Neryth trading name in Türkiye.', 'By registering, you confirm that you are authorised to act for the named organisation and can accept these terms and the Privacy Notice.'] },
      { heading: 'Evaluation', body: ['The evaluation lasts 30 days after verified email activation. It includes one active operational site, two operational users, 250 MiB of protected storage, and 25 assisted actions per rolling month. The operational site may be a vessel, facility, factory, or field site.', 'The evaluation does not renew automatically and no card is required. One evaluation is allowed per canonical owner email. Expired workspaces may enter a restricted state before suspension.'] },
      { heading: 'Accounts and acceptable use', body: ['Keep account credentials confidential, use accurate registration details, and notify us about suspected compromise. You are responsible for users you authorise.', 'Do not use Neryth to break law, harm people or systems, interfere with security controls, send malicious material, test access without permission, or resell evaluation access.'] },
      { heading: 'Customer data', body: ['You retain rights in data you submit. You give Neryth the limited permission needed to host, process, protect, transmit, and display that data to provide the service.', 'You must have authority to submit personal, operational-site, asset, equipment, maintenance, and document data. Do not submit regulated or highly sensitive data unless a written agreement expressly covers it.'] },
      { heading: 'Paid services', body: ['Core, Complete, and Enterprise prices shown on the website are market test hypotheses. Paid self-service activation is not available in this release.', 'A paid service begins only under an accepted order that states price, taxes, period, limits, renewal, support, migration, and payment terms. The evaluation never converts to paid use by silence.'] },
      { heading: 'Service boundary', body: ['Neryth is a software workspace for maintenance operations across sectors, not a classification society, surveyor, safety authority, engineering signatory, auditor, or substitute for professional judgement. Users remain responsible for operational safety, maintenance decisions, records, and regulatory duties.', 'During an evaluation, availability and features may change. We do not promise a certification, regulatory acceptance, uninterrupted service, or a particular business outcome.'] },
      { heading: 'Suspension, export, and termination', body: ['We may restrict or suspend access for expiry, abuse, security risk, legal duty, or a material breach. Where reasonably possible, we will provide notice and an opportunity to export supported data.', 'You may stop using the evaluation at any time. Termination does not remove duties that by their nature should continue, including confidentiality, lawful use, and responsibility for submitted data.'] },
      { heading: 'Liability and governing law', body: ['Nothing in these terms excludes liability that cannot lawfully be excluded. Subject to mandatory law, neither party is liable for indirect or consequential loss arising from the free evaluation.', 'These terms are governed by the laws of Türkiye. Courts and enforcement offices in Istanbul have jurisdiction for business disputes, subject to any mandatory rule that applies.'] },
    ],
  ),
  document(
    'cookies',
    'Cookie and Device Storage Notice',
    'Cookies',
    'How the Neryth website and application use essential browser storage.',
    ['operator-approval-2026-08-23', 'landing-storage-scan-2026-08-23', 'application-session-review-2026-08-23'],
    [
      { heading: 'Current website behaviour', body: ['The public Neryth website does not set advertising or behavioural analytics cookies in this release. It uses local static assets needed to display and navigate the pages.'] },
      { heading: 'Application storage', body: ['The application uses strictly necessary session and security cookies to sign users in, protect requests, and rotate access. It may use device storage for language, theme, interface preferences, installation state, and bounded work state.', 'Security credentials are not intentionally placed in readable device storage. Browser settings that block essential storage may prevent sign in or saved preferences from working.'] },
      { heading: 'Optional technologies', body: ['If a later release introduces a nonessential measurement, advertising, or personalisation technology, it will not be activated where consent is required until a clear choice is provided. This notice will identify its purpose and duration.'] },
      { heading: 'Managing storage', body: ['You can remove cookies and device storage through browser settings. Essential records may be recreated when you sign in again. Removing them can sign you out or reset preferences.'] },
      { heading: 'Contact and changes', body: ['Questions can be sent to support.neryth@gmail.com. Material changes receive a new version and effective date.'] },
    ],
  ),
  document(
    'refunds',
    'Refund Policy',
    'Refunds',
    'Refund rules for any future paid Neryth order and the current no-card evaluation.',
    ['operator-approval-2026-08-23', 'paid-checkout-disabled-2026-08-23', 'commercial-governance-2026-08-23'],
    [
      { heading: 'Current evaluation', body: ['The current 30-day evaluation is free of charge, asks for no card, and does not renew automatically. There is therefore no evaluation payment to refund.'] },
      { heading: 'Future paid orders', body: ['Paid self-service checkout is disabled in this release. Before any paid order, the checkout and order terms will identify the seller of record, price, taxes, period, renewal, and applicable refund rights.', 'If paid checkout is enabled later, a buyer may request a refund within 14 calendar days of the initial purchase. Mandatory rights, duplicate charges, unauthorised charges, and service defects are handled according to applicable law and the order terms.'] },
      { heading: 'How to request a refund', body: ['Send the account email, organisation name, order reference, payment date, and reason to support.neryth@gmail.com. Do not send full card or bank credentials.', 'We will acknowledge the request, verify authority, and route an eligible payment through the seller of record. A completed refund may deactivate paid access and timing can depend on the payment method and financial institution.'] },
      { heading: 'Limits', body: ['Fees for completed custom migration, training, travel, or separately accepted professional services may be nonrefundable once delivered, unless mandatory law or the order says otherwise.', 'Currency conversion and bank charges outside the seller of record may not be recoverable. This policy does not reduce rights that cannot lawfully be waived.'] },
    ],
  ),
  document(
    'security',
    'Security and Responsible Reporting',
    'Security',
    'Neryth security responsibilities, reporting channel, and claim boundaries.',
    ['operator-approval-2026-08-23', 'security-boundary-review-2026-08-23', 'responsible-reporting-channel-2026-08-23'],
    [
      { heading: 'Report a concern', body: ['Send a concise description, affected page, observed impact, and safe reproduction steps to support.neryth@gmail.com. Do not include passwords, secret tokens, personal data that is not yours, or destructive proof.', 'We will acknowledge a credible report and coordinate validation and remediation based on severity and available evidence.'] },
      { heading: 'Safe reporting expectations', body: ['Act in good faith, avoid privacy violations, service disruption, social engineering, persistence, data alteration, and access beyond the minimum needed to describe the issue.', 'Keep details that would expose users confidential until there has been a reasonable remediation opportunity. This page does not authorise testing against customer workspaces or third party systems.'] },
      { heading: 'Security approach', body: ['Neryth applies layered account, access, validation, monitoring, recovery, and operational controls proportionate to the service and risk. Controls are reviewed as the product changes.', 'This statement is not a certification, penetration test result, guarantee against every incident, or claim that a control is effective in every environment.'] },
      { heading: 'Customer responsibility', body: ['Customers must protect accounts, assign access carefully, review activity, maintain accurate contacts, and notify Neryth promptly about suspected compromise or unsafe content.'] },
    ],
  ),
  document(
    'dpa',
    'Data Processing Addendum',
    'DPA',
    'Baseline data processing terms for business customer data handled by Neryth.',
    ['operator-approval-2026-08-23', 'privacy-data-map-2026-08-23', 'service-provider-boundary-2026-08-23'],
    [
      { heading: 'When this addendum applies', body: ['This addendum applies when an accepted business order identifies the customer as controller and Neryth as processor for personal data submitted to the service. It does not replace duties each party has for data it controls independently.', 'For the free evaluation, these clauses describe the baseline processing boundary but do not create paid support, custom retention, or regulatory certification.'] },
      { heading: 'Subject and duration', body: ['Processing covers hosting and operating customer maintenance records, user accounts, files, support material, security records, and related service activity for the evaluation or order term plus a bounded deletion and recovery period.', 'Data subjects may include authorised customer staff, contractors, field and facility personnel, suppliers, and contacts recorded by the customer. Data categories depend on what the customer submits.'] },
      { heading: 'Instructions and purpose', body: ['Neryth processes customer personal data only on documented instructions in the agreement, product configuration, authorised requests, and applicable law. We will notify the customer if an instruction appears unlawful unless law prevents notice.', 'The customer is responsible for lawful collection, notices, permissions, data accuracy, access decisions, and instructions.'] },
      { heading: 'People and service providers', body: ['People authorised to handle customer personal data are subject to confidentiality duties and receive access appropriate to their work.', 'Neryth may use service providers for hosting, security, email, protected storage, support, and optional assisted features under written data protection duties. Current provider information and a reasonable objection path are available through support.neryth@gmail.com.'] },
      { heading: 'Safeguards and incidents', body: ['Neryth maintains safeguards appropriate to the nature of the service, the available evidence, and the risk to people. The customer remains responsible for secure configuration and authorised use.', 'After confirming a personal data incident affecting customer data, Neryth will notify the customer without undue delay and provide information reasonably available for the customer response.'] },
      { heading: 'Rights, return, and deletion', body: ['Taking account of the service, Neryth will provide reasonable assistance with verified requests from data subjects and with customer compliance duties. The customer remains the primary response point for its data subjects.', 'At the end of service, the customer may export supported data during the available access window. Neryth will delete or return customer personal data according to the agreement, bounded recovery schedule, and legal retention duties.'] },
      { heading: 'International transfers and assurance', body: ['Where a restricted international transfer requires a safeguard, the parties will use an appropriate lawful mechanism. The customer will provide information needed to assess its use case.', 'Reasonable compliance information can be provided under confidentiality. Any customer inspection must protect other customers, security, confidential information, and service continuity.'] },
      { heading: 'Priority and contact', body: ['If this addendum conflicts with general terms about processing customer personal data, this addendum controls for that subject. A signed order or later signed addendum may add specific instructions.', 'Data protection requests can be sent to support.neryth@gmail.com.'] },
    ],
  ),
]);
