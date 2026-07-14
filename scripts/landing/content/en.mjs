const enPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth, Maintenance operations for eleven sectors',
    description: 'Work orders, planned maintenance and field records on one platform. Eleven sector presets; modules and indicators in your sector\'s terminology. Istanbul, private beta 2026.',
    eyebrow: 'Maintenance operations',
    heading: 'The language of maintenance changes by sector. So does the platform.',
    intro: 'Work orders, planned maintenance and field records in one flow. Modules, fields and indicators arrive in your sector\'s own terminology; not a translated interface.',
  }),
  product: Object.freeze({
    title: 'Product — Neryth, Eight modules, one discipline',
    description: 'Work orders, planned maintenance, checklists, parts & BOM, AI assistant, reporting, mobile field app and compliance — eight modules, eleven sector presets.',
    eyebrow: 'Product',
    heading: 'Eight modules, one discipline.',
    intro: 'Work orders, planned maintenance, checklists, parts, the AI assistant, reporting, the mobile field app and compliance. Each module opens with your sector\'s preset.',
  }),
  solutions: Object.freeze({
    title: 'Solutions — Neryth, Eleven sectors in their own language',
    description: 'Eleven sector presets; module names, form fields, indicator definitions and role labels in your sector\'s real terminology.',
    eyebrow: 'Solutions, 11 sectors',
    heading: 'In your sector\'s language.',
    intro: 'Module names, form fields, indicator definitions and role labels change with your sector. The terminology your team already uses — not a translated interface.',
  }),
  pricing: Object.freeze({
    title: 'Pricing — Neryth, Coming soon',
    description: 'During the private beta, pricing questions go straight to the founding team. At general availability, transparent facility-based tiers will be published here.',
    eyebrow: 'Pricing',
    heading: 'Transparent pricing. Coming soon.',
    intro: 'During the private beta, pricing questions go straight to the founding team. At general availability, facility-based tiers will be published here as an open table.',
  }),
  resources: Object.freeze({
    title: 'Resources — Neryth, A maintenance operations library',
    description: 'Documentation, sector posts, FAQs and a monthly newsletter — published in stages. The most-asked questions and the topics on deck are here.',
    eyebrow: 'Resources',
    heading: 'A maintenance operations library — coming together in stages.',
    intro: 'Documentation, sector posts, FAQs, a monthly newsletter and a roadmap. For now, the most-asked questions and the topics on deck are below.',
  }),
  about: Object.freeze({
    title: 'About — Neryth, Two founders, one product',
    description: 'Neryth is for maintenance teams ready to leave the spreadsheet-and-chat scramble behind. The technician in the field and the manager at the desk work in one place.',
    eyebrow: 'Story',
    heading: 'Two founders. One product.',
    intro: 'Neryth is for teams ready to leave the spreadsheet-and-chat scramble behind. The technician in the field and the manager at the desk finally work in the same place.',
  }),
  contact: Object.freeze({
    title: 'Contact — Neryth, Twenty minutes on a live panel',
    description: 'No slideshow, no sales pitch. Let us show how your own facility would run inside Neryth on real screens; we reply within one business day.',
    eyebrow: 'Let\'s talk',
    heading: 'No slideshow. Twenty minutes on a live panel.',
    intro: 'No sales pitch either. We show how your own facility would run inside Neryth, on real screens, and get back to you within a day.',
  }),
});

const enSectorAtlas = Object.freeze({
  default: Object.freeze({ name: 'General', proofLine: 'If none of the ten quite match, combine modules into your own preset — work orders, planned maintenance, parts and certificates, your way.', terms: ['Your own preset', 'Work orders', 'Planned maintenance'], imageKey: null, href: '/en/solutions/#sector-default' }),
  maritime: Object.freeze({ name: 'Maritime', proofLine: 'Class & flag certificates, drydock calendar, crew rotations and engine running hours in one panel. Port-waiting time shows in the WO-linked report.', terms: ['Class', 'Flag', 'Drydock'], imageKey: null, href: '/en/solutions/#sector-maritime' }),
  aviation: Object.freeze({ name: 'Aviation', proofLine: 'Part-145 form management, hangar slot booking, pre-flight check timeline and B1/B2 license tracking. Spare-part dispatch is bound to the work order.', terms: ['Part-145', 'Hangar', 'B1 / B2'], imageKey: null, href: '/en/solutions/#sector-aviation' }),
  manufacturing: Object.freeze({ name: 'Manufacturing', proofLine: 'OEE indicator, shift handover control and line-level performance view. Quality-control records are captured inside the work order.', terms: ['OEE', 'Shift', 'Line'], imageKey: null, href: '/en/solutions/#sector-manufacturing' }),
  facility: Object.freeze({ name: 'Facilities', proofLine: 'HVAC fault tracking, elevator periodic inspection, floor-occupancy data and the fire-system audit calendar — all in one place.', terms: ['HVAC', 'Elevator', 'Fire'], imageKey: null, href: '/en/solutions/#sector-facility' }),
  transportation: Object.freeze({ name: 'Logistics', proofLine: 'Fleet PM schedule, cold-chain temperature log, vehicle-permit validity and driver shifts — one place, one record.', terms: ['Fleet', 'Cold chain', 'Permits'], imageKey: null, href: '/en/solutions/#sector-transportation' }),
  energy: Object.freeze({ name: 'Energy', proofLine: 'Periodic transformer tests, LOTO procedure, grid-fault tickets and solar/wind meter logs — audit-ready, no telemetry stack required.', terms: ['Transformer', 'LOTO', 'Grid'], imageKey: null, href: '/en/solutions/#sector-energy' }),
  telecommunications: Object.freeze({ name: 'Telecom', proofLine: 'Outage tracking for BTS sites, crew routing, battery-bank inspection records and antenna certificate tracking — in the technician panel.', terms: ['BTS', 'Site', 'Battery'], imageKey: null, href: '/en/solutions/#sector-telecommunications' }),
  agriculture: Object.freeze({ name: 'Agriculture', proofLine: 'Greenhouse climate control, irrigation programme, tractor running hours and harvest report — laid out on the season calendar.', terms: ['Greenhouse', 'Irrigation', 'Tractor'], imageKey: null, href: '/en/solutions/#sector-agriculture' }),
  construction: Object.freeze({ name: 'Construction', proofLine: 'Periodic crane inspection, OHS checks and incident logging, site equipment inventory and the equipment-cost report — all signed off.', terms: ['Cranes', 'OHS', 'Incidents'], imageKey: null, href: '/en/solutions/#sector-construction' }),
  water: Object.freeze({ name: 'Water & Waste', proofLine: 'Pump performance, sample chain-of-custody, flow report and the regulatory compliance calendar — from lab to field.', terms: ['Pump', 'Sample', 'Flow'], imageKey: null, href: '/en/solutions/#sector-water' }),
});

const enProduct = Object.freeze({
  kicker: 'Modules',
  lead: 'The parts of a working maintenance operation.',
  syntheticLabel: 'SYNTHETIC / DEMO',
  domain: 'app.neryth.com',
  modules: Object.freeze([
    Object.freeze({ name: 'Work orders', title: 'From open to close, on a single line.', body: 'Draft → open → in progress → done. Each work order carries its status, certificates, checklist and parts pull together.' }),
    Object.freeze({ name: 'Planned maintenance', title: 'When maintenance is due, the work order opens itself.', body: 'Time, running-hour and counter triggers on one calendar. Overdue red, upcoming amber — the plan\'s health at a glance.' }),
    Object.freeze({ name: 'Checklists', title: 'Filled in the field, filed as evidence.', body: 'Drag-and-drop fields, conditional steps, required photos and sign-off. A flow finished on a phone lands on the manager\'s desk as a PDF.' }),
    Object.freeze({ name: 'Parts & BOM', title: 'Parts are dispatched from the work order.', body: 'Every asset\'s BOM is linked, every stock level current. Below-threshold items turn amber, zeroed items red; the purchase trigger lands in the manager\'s queue.' }),
    Object.freeze({ name: 'AI assistant', title: 'Finds the answer in your own manuals and cites the source.', body: 'The “what torque?” question is answered in one message. The assistant is bound to your data and every answer points to a page number.' }),
    Object.freeze({ name: 'Reporting', title: 'MTBF, MTTR, OEE — in your sector\'s language.', body: 'Monthly summary as a PDF, raw data as CSV. Whatever the auditor asks is three clicks away.' }),
    Object.freeze({ name: 'Mobile & field', title: 'The technician\'s day, on a single screen.', body: 'Today\'s tasks, QR scan, photo, signature and offline capture. Auto-sync in the background once a signal returns.' }),
    Object.freeze({ name: 'Compliance', title: 'The certificate calendar: amber at 60 days, red at 30.', body: 'Class, flag, SOLAS, MLC — whichever applies, validity tracking sits on one panel.' }),
  ]),
  tourTitle: 'One work order\'s journey, in seven steps.',
  tourLead: 'A synthetic record, WO-DEMO-2041, travels through seven modules.',
  ctaTitle: 'Your sector\'s language, in twenty minutes.',
  ctaBody: 'Bring a real scenario from your facility and we\'ll walk it through a live panel together. No slides.',
});

const enPricing = Object.freeze({
  badge: 'Private beta',
  scopeNote: 'Pricing, scope and setup questions go straight to the founding team.',
  scopeKicker: 'Pricing roadmap',
  scopeTitle: 'From today to an open table, in three stages.',
  scopeLead: 'As private beta moves toward general availability, pricing becomes an open table on this page.',
  scope: Object.freeze([
    Object.freeze({ title: 'Now · Private beta', body: 'Talk to the founders. Pricing, scope and setup questions go straight to the founding team. Terms for beta participants are agreed together.' }),
    Object.freeze({ title: 'Next · Public beta', body: 'Self-serve onboarding. Sign-up and setup become self-serve; price ranges are announced on this page.' }),
    Object.freeze({ title: 'Later · General availability', body: 'The open table. Facility-based tiers, module options and seat counts — all on this page, in an open table.' }),
  ]),
  processKicker: 'Three stages',
  processTitle: 'From private beta to the open table.',
  steps: Object.freeze([
    'One-to-one setup support and beta terms in writing.',
    'Published price ranges and a trial period.',
    'Facility-based tiers with no hidden line items.',
  ]),
  ctaKicker: 'Join the beta',
  ctaTitle: 'Let’s agree the beta terms together.',
  ctaBody: 'Tell us about your facility and your needs; we reply within one business day.',
  ctaLabel: 'Get in touch',
});

const enResources = Object.freeze({
  introNote: 'Documentation, sector posts, FAQs, a monthly newsletter and a roadmap are being published in stages.',
  pathKicker: 'Library roadmap',
  pathTitle: 'Fundamentals first, then sector depth.',
  pathLead: 'We publish in the order field teams ask: setup documentation first, then sector playbooks, then a regular newsletter.',
  pathSteps: Object.freeze([
    Object.freeze({ route: 'product', label: 'Now · Core documentation' }),
    Object.freeze({ route: 'solutions', label: 'Next · Sector posts' }),
    Object.freeze({ route: 'contact', label: 'Later · Monthly newsletter' }),
  ]),
  noteKicker: 'Once a month, paperless',
  noteTitle: 'The monthly maintenance operations newsletter.',
  noteBody: 'Sector practices and product updates. No advertising, once a month.',
  noteCta: 'Subscribe by e-mail',
});

const enAbout = Object.freeze({
  quoteLabel: 'Why it exists, where it is going',
  quote: 'In one sentence: the same discipline, eleven languages.',
  quoteCaption: 'From the field to operations, one panel.',
  principlesKicker: 'Three values, one direction',
  principlesTitle: 'Every decision passes through these three lines.',
  principlesLead: 'We design by stepping into the user’s shoes. Every engineering decision and sector study starts in the field.',
  principles: Object.freeze([
    Object.freeze({ title: 'Field-first', body: 'If a feature does not work on a technician’s phone, it does not belong on the manager’s panel either.' }),
    Object.freeze({ title: 'Sector language', body: 'We do not invent labels; we put the sector’s own term on screen.' }),
    Object.freeze({ title: 'Manual entry is honest data', body: 'We do not wait for sensors. A technician’s typed reading, photo and signature make a trustworthy record.' }),
  ]),
  ctaKicker: 'Last word',
  ctaTitle: 'See Neryth.',
  ctaBody: 'Spend twenty minutes with us, running your own facility’s scenario on a live panel.',
  ctaLabel: 'Request demo',
});

const enContact = Object.freeze({
  primaryCta: 'Request demo',
  agendaKicker: 'Two channels, one team',
  agendaTitle: 'Reach us your way.',
  agendaLead: 'Start by email or request a twenty-minute slot; we reply within one business day.',
  agenda: Object.freeze([
    Object.freeze({ title: 'Email, fastest', body: 'hello@neryth.com · Reply within one business day.' }),
    Object.freeze({ title: 'Calendar', body: 'Request a 20-minute slot. Mon–Fri, 09:00–18:00, Istanbul.' }),
    Object.freeze({ title: 'Demo request form', body: 'Five fields and a message. A ready-made draft opens in your email app.' }),
  ]),
  channelKicker: 'Demo request',
  channelTitle: 'Demo request form.',
  channelBody: 'Your details are used only for this conversation; the message reaches us when you send it.',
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
      eyebrow: 'Eleven sectors · One platform',
      title: 'The language of maintenance changes by sector. So does the platform.',
      body: 'Work orders, planned maintenance and field records in one flow. Modules, fields and indicators arrive in your sector\'s own terminology; not a translated interface.',
      primary: 'Request demo',
      secondary: 'See solutions',
    }),
    field: Object.freeze({
      title: 'Evidence starts in the field.',
      items: ['Photo', 'Meter', 'Sign-off'],
    }),
    sectors: Object.freeze({
      title: 'Eleven presets, each in its own language.',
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
      title: 'See it on your own scenario, on a live panel.',
      primary: 'Request demo',
      secondary: 'Explore the product',
    }),
  }),
  nav: Object.freeze({
    product: 'Product',
    sectors: 'Solutions',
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
    statement: 'Maintenance operations for eleven industrial sectors. Istanbul-based. Private beta, 2026.',
    emailLabel: 'Talk with the team',
    email: 'hello@neryth.com',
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
