const enPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth — Maintenance has a clearer language.',
    description: 'Neryth is a maintenance operations workspace that helps teams turn field signals into clear records and visible next steps.',
    eyebrow: 'A new rhythm for maintenance operations',
    heading: 'Maintenance has a clearer language.',
    intro: 'Turn the signal from the field into a record your team can act on. Neryth brings the work, context, and next step into one workspace.',
  }),
  product: Object.freeze({
    title: 'Product — Neryth',
    description: 'The Neryth product approach helps maintenance teams see records, work orders, and operational context in one connected flow.',
    eyebrow: 'Product approach',
    heading: 'The record, context, and next step belong together.',
    intro: 'Neryth is designed to give everyday maintenance decisions a clearer and more traceable flow.',
  }),
  sectors: Object.freeze({
    title: 'Sectors — Neryth',
    description: 'A Neryth workspace that keeps the shared discipline of maintenance visible while respecting the language of each field.',
    eyebrow: 'Sectors',
    heading: 'One discipline, many field languages.',
    intro: 'From maritime and manufacturing to facilities and energy, start with context without losing the operating thread.',
  }),
  pricing: Object.freeze({
    title: 'Pricing — Neryth',
    description: 'Explore the Neryth private beta scope and find a practical starting path for your maintenance team.',
    eyebrow: 'Pricing',
    heading: 'Let’s understand the need before we size the start.',
    intro: 'Neryth is currently working with selected teams in a private beta. We can clarify the scope and the right starting path together.',
  }),
  resources: Object.freeze({
    title: 'Resources — Neryth',
    description: 'Neryth resources and field notes for teams who want maintenance operations to become easier to understand.',
    eyebrow: 'Resources',
    heading: 'A shared notebook for better maintenance decisions.',
    intro: 'Practical notes for thinking about field records, team rhythm, and management visibility together.',
  }),
  about: Object.freeze({
    title: 'About — Neryth',
    description: 'The Neryth team’s approach to making maintenance operations clearer, more traceable, and calmer for the people doing the work.',
    eyebrow: 'About Neryth',
    heading: 'We are here to make complex operations easier to read.',
    intro: 'Neryth began with a simple product idea: make maintenance work visible and keep decisions close to the field.',
  }),
  contact: Object.freeze({
    title: 'Contact — Neryth',
    description: 'Talk with Neryth about your maintenance operation and find a realistic next step together.',
    eyebrow: 'Contact',
    heading: 'Let’s look at the first signal from your field.',
    intro: 'Send your questions and context to sales@neryth.com; our team will reply with a realistic next step.',
  }),
});

const enSectorAtlas = Object.freeze({
  default: Object.freeze({ name: 'General maintenance', proofLine: 'Keep assets, maintenance plans, and work-order records in one operating flow.', terms: ['Asset', 'Planned maintenance', 'Work order'], imageKey: null, href: '/en/sectors.html#sector-default' }),
  maritime: Object.freeze({ name: 'Maritime', proofLine: 'Carry vessel, machinery, and shift context together in the maintenance record.', terms: ['Vessel', 'Engine room', 'Shift'], imageKey: null, href: '/en/sectors.html#sector-maritime' }),
  aviation: Object.freeze({ name: 'Aviation', proofLine: 'Organize aviation maintenance checks and evidence steps in one record chain.', terms: ['Airworthiness', 'Checklist', 'Evidence'], imageKey: null, href: '/en/sectors.html#sector-aviation' }),
  manufacturing: Object.freeze({ name: 'Manufacturing', proofLine: 'Bring line, equipment, and downtime context into work-order prioritization.', terms: ['Line', 'Equipment', 'Downtime'], imageKey: null, href: '/en/sectors.html#sector-manufacturing' }),
  facility: Object.freeze({ name: 'Facility management', proofLine: 'Connect building, area, and service requests to work orders the team can follow.', terms: ['Building', 'Area', 'Service request'], imageKey: null, href: '/en/sectors.html#sector-facility' }),
  transportation: Object.freeze({ name: 'Transportation', proofLine: 'Keep vehicle, route, and meter context alongside field records.', terms: ['Vehicle', 'Route', 'Meter'], imageKey: null, href: '/en/sectors.html#sector-transportation' }),
  energy: Object.freeze({ name: 'Energy', proofLine: 'Organize measurement and maintenance steps for field equipment by facility.', terms: ['Equipment', 'Measurement', 'Facility'], imageKey: null, href: '/en/sectors.html#sector-energy' }),
  telecommunications: Object.freeze({ name: 'Telecommunications', proofLine: 'Bring field assets and intervention steps together with facility and team context.', terms: ['Field asset', 'Intervention', 'Team'], imageKey: null, href: '/en/sectors.html#sector-telecommunications' }),
  agriculture: Object.freeze({ name: 'Agriculture', proofLine: 'Keep equipment, plot, and seasonal maintenance work in one plan and record flow.', terms: ['Equipment', 'Plot', 'Seasonal maintenance'], imageKey: null, href: '/en/sectors.html#sector-agriculture' }),
  construction: Object.freeze({ name: 'Construction', proofLine: 'Make site assets and field checks visible through accountable team steps.', terms: ['Site', 'Field check', 'Accountable team'], imageKey: null, href: '/en/sectors.html#sector-construction' }),
  water: Object.freeze({ name: 'Water & wastewater', proofLine: 'Bring pump, line, and facility maintenance records together with measurement context.', terms: ['Pump', 'Line', 'Facility'], imageKey: null, href: '/en/sectors.html#sector-water' }),
});

const enProduct = Object.freeze({
  kicker: 'Two roles · One record chain',
  lead: 'The technician turns a field signal into evidence; the manager follows the same record through priority, assignment, and reporting.',
  syntheticLabel: 'SYNTHETIC / DEMO',
  domain: 'app.neryth.com',
  journeys: Object.freeze([
    Object.freeze({
      id: 'technician',
      role: 'Technician',
      title: 'Turn the field signal into a record.',
      steps: Object.freeze([
        Object.freeze({ id: 'receive', label: 'Receive', detail: 'See the assigned work with its priority and facility context.', signal: 'WO-DEMO-2041 · New' }),
        Object.freeze({ id: 'inspect', label: 'Inspect', detail: 'Open the checklist and existing maintenance note in the same record.', signal: 'Checklist · 04 steps' }),
        Object.freeze({ id: 'record', label: 'Record evidence', detail: 'Attach field evidence such as a photo, meter reading, or sign-off.', signal: 'Evidence · 03 items' }),
        Object.freeze({ id: 'sync', label: 'Sync', detail: 'Move changes into the record chain when the connection returns.', signal: 'Sync · Ready' }),
      ]),
    }),
    Object.freeze({
      id: 'manager',
      role: 'Manager',
      title: 'Carry the same record into a decision.',
      steps: Object.freeze([
        Object.freeze({ id: 'prioritize', label: 'Prioritize', detail: 'Order open work by facility and operational context.', signal: 'Queue · 08 open' }),
        Object.freeze({ id: 'assign', label: 'Assign', detail: 'Route the work to the right team member and facility role.', signal: 'Assignment · Field team' }),
        Object.freeze({ id: 'verify', label: 'Verify', detail: 'Review field evidence and completed checklist steps.', signal: 'Review · Evidence found' }),
        Object.freeze({ id: 'report', label: 'Report', detail: 'Carry closing evidence into an operations-facing report.', signal: 'Report · Ready' }),
      ]),
    }),
  ]),
});

const enPricing = Object.freeze({
  badge: 'Private beta',
  scopeNote: 'Scope and pricing are shared in writing after the demo, based on facility count and rollout needs.',
  scopeKicker: 'An open frame',
  scopeTitle: 'The right start comes before a single number.',
  scopeLead: 'We do not split Neryth into ready-made packages before understanding your maintenance rhythm. First, we describe the flow that should create value.',
  scope: Object.freeze([
    Object.freeze({ title: 'Facility context', body: 'Facility count, sector language, and team boundaries shape the starting scope.' }),
    Object.freeze({ title: 'Operating flow', body: 'We assess the work order, field evidence, and reporting need through one shared scenario.' }),
    Object.freeze({ title: 'Written proposal', body: 'After the conversation, we send the scope, data needs, and practical starting path in writing.' }),
  ]),
  processKicker: 'After the demo',
  processTitle: 'Three clear outputs for a decision.',
  steps: Object.freeze([
    'Facility count, role distribution, and current maintenance rhythm become clear.',
    'The data and integration boundary for the most important scenario is written down.',
    'Starting scope and pricing are shared with you in writing after the conversation.',
  ]),
  ctaKicker: 'Private beta',
  ctaTitle: 'Measure the scope together.',
  ctaBody: 'The 20-minute conversation exists to ask the right questions before we quote a price.',
  ctaLabel: 'Plan a demo',
});

const enResources = Object.freeze({
  introNote: 'Instead of an open library, we start the evaluation with a real maintenance scenario. The route below helps you inspect the product in your own context.',
  pathKicker: 'Evaluator path',
  pathTitle: 'Read the product in three short stops.',
  pathLead: 'See the record chain first, then the language of sectors, then the private-beta starting scope. Each stop opens a real local page.',
  pathSteps: Object.freeze([
    Object.freeze({ route: 'product', label: 'Explore the product flow' }),
    Object.freeze({ route: 'sectors', label: 'Open the sector atlas' }),
    Object.freeze({ route: 'pricing', label: 'Read the private-beta scope' }),
  ]),
  noteKicker: 'Evaluate together',
  noteTitle: 'The answer lives in your operating context.',
  noteBody: 'Rather than sending a ready-made PDF or an empty content card, we discuss your most urgent maintenance scenario and define the necessary evidence together.',
  noteCta: 'Talk with the team',
});

const enAbout = Object.freeze({
  quoteLabel: 'Neryth working approach',
  quote: 'A good maintenance record carries the work from the field to the manager’s decision without losing its context.',
  quoteCaption: 'The measure behind the Neryth product idea',
  principlesKicker: 'How we work',
  principlesTitle: 'Keep the boundaries while making the work clearer.',
  principlesLead: 'Before being a claim on a homepage, Neryth is a working approach that takes the context carried by maintenance teams seriously.',
  principles: Object.freeze([
    Object.freeze({ title: 'Start in the field', body: 'Our first question is what signal the team actually records and where the record breaks.' }),
    Object.freeze({ title: 'Protect the record chain', body: 'When the work order, evidence, and closing stay connected, the decision becomes easier to understand.' }),
    Object.freeze({ title: 'Speak in measures', body: 'Every start makes the scope, data needs, and success measure explicit in writing.' }),
  ]),
  ctaKicker: 'See the approach in your field',
  ctaTitle: 'Start with your maintenance scenario.',
  ctaBody: 'One realistic flow can show whether Neryth has a meaningful place in your operation.',
  ctaLabel: 'Talk with the team',
});

const enContact = Object.freeze({
  primaryCta: 'Plan a demo by email',
  agendaKicker: '20 minutes',
  agendaTitle: 'What do we clarify together?',
  agendaLead: 'This is not a sales form or an automated signup flow. Share your context in a short email; we will prepare the conversation around these three steps.',
  agenda: Object.freeze([
    Object.freeze({ title: 'Listen to context', body: 'We learn your sector, facility count, and the maintenance step that costs the team the most time today.' }),
    Object.freeze({ title: 'Choose one scenario', body: 'Together, we follow one work order from opening through evidence to closing.' }),
    Object.freeze({ title: 'Write the next step', body: 'Scope, data needs, and a practical starting path become a clear note at the end of the conversation.' }),
  ]),
  channelKicker: 'Direct channel',
  channelTitle: 'Start with an email.',
  channelBody: 'The link below opens a prepared draft where you can add your sector, facility count, and most urgent maintenance scenario.',
});

export const en = Object.freeze({
  locale: 'en',
  direction: 'ltr',
  languageName: 'English',
  alternateLanguageName: 'Türkçe',
  sectorAtlas: enSectorAtlas,
  product: enProduct,
  pricing: enPricing,
  resources: enResources,
  about: enAbout,
  contact: enContact,
  home: Object.freeze({
    hero: Object.freeze({
      eyebrow: '11 sectors · One record chain',
      title: 'Maintenance has a clearer language. The record chain stays intact.',
      body: 'Neryth keeps the work order, field evidence, and maintenance decision in one flow that respects your facility’s sector language.',
      primary: 'See your scenario',
      secondary: '90-sec product tour',
    }),
    field: Object.freeze({
      title: 'Evidence starts in the field.',
      items: ['Photo', 'Meter', 'Sign-off'],
    }),
    sectors: Object.freeze({
      title: '11 sectors, your facility’s language.',
      featured: ['Maritime', 'Aviation', 'Manufacturing', 'Energy', 'Water & Wastewater'],
    }),
    workOrder: Object.freeze({
      title: 'One work order. The same record from start to finish.',
      states: ['Issue opened', 'The right technician assigned', 'Checklist completed in the field', 'Synced when the connection returned', 'Closing evidence became a report'],
    }),
    ai: Object.freeze({
      title: 'Not an answer; an answer with a source.',
      citation: 'MAN-DEMO-001 · §6.3 · p.142',
    }),
    trust: Object.freeze({
      title: 'Boundaries stay visible.',
      items: ['Tenant', 'Facility', 'Role'],
    }),
    proof: Object.freeze({
      title: 'Private beta, measurable scenarios.',
      body: 'We build one maintenance scenario together during the demo, then write down the scope, data needs, and success measure before the next step.',
    }),
    closing: Object.freeze({
      title: 'Maintenance has a clearer language. The record stays together.',
      primary: 'See your scenario',
      secondary: 'Explore the product',
    }),
  }),
  nav: Object.freeze({
    product: 'Product',
    sectors: 'Sectors',
    security: 'Trust boundary',
    pricing: 'Pricing',
    resources: 'Resources',
    about: 'About',
    login: 'Log in',
    demo: 'Plan a demo',
    menu: 'Open menu',
    close: 'Close menu',
    navigationLabel: 'Main navigation',
    drawerLabel: 'Mobile navigation',
    languageLabel: 'Language selection',
  }),
  footer: Object.freeze({
    statement: 'Maintenance has a clearer language. The record stays together.',
    emailLabel: 'Talk with the team',
    email: 'sales@neryth.com',
    copyright: 'Neryth · 2026',
    note: 'Product scope and the right starting path are assessed with the real context of your operation.',
  }),
  actions: Object.freeze({
    learnMore: 'Explore the approach',
    contact: 'Talk with the team',
    appLogin: 'Log in to Neryth',
  }),
  pages: enPages,
});
