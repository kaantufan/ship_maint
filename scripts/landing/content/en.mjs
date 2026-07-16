const enPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth | Maintenance operations',
    description: 'A clearer workspace for maintenance teams across sectors.',
    eyebrow: 'Maintenance operations',
    heading: 'Maintenance operations shaped around your sector.',
    intro: 'Make maintenance work clearer and more organised for your teams.',
  }),
  product: Object.freeze({
    title: 'Product | Neryth',
    description: 'Explore Neryth for planning, field work, and operational visibility.',
    eyebrow: 'Product',
    heading: 'Maintenance work, in one product.',
    intro: 'Planning, field work, and operational visibility come together in one product experience.',
  }),
  solutions: Object.freeze({
    title: 'Solutions | Neryth',
    description: 'Explore the sectors supported by Neryth.',
    eyebrow: 'Solutions',
    heading: 'A maintenance approach suited to your sector.',
    intro: 'Find your sector and evaluate the product for your team.',
  }),
  pricing: Object.freeze({
    title: 'Pricing | Neryth',
    description: 'Discuss the right scope for your team.',
    eyebrow: 'Pricing',
    heading: 'Let’s discuss the right scope for your team.',
    intro: 'Pricing is shared for the scope agreed during the conversation.',
  }),
  resources: Object.freeze({
    title: 'Resources | Neryth',
    description: 'A concise overview of the product, solutions, and pricing.',
    eyebrow: 'Resources',
    heading: 'Clear resources for evaluating Neryth.',
    intro: 'Start with the topic closest to your need.',
  }),
  about: Object.freeze({
    title: 'About | Neryth',
    description: 'A clearer workspace for maintenance teams.',
    eyebrow: 'About',
    heading: 'A clearer workspace for maintenance teams.',
    intro: 'Neryth is being built to make maintenance work easier to plan, coordinate, and review.',
  }),
  contact: Object.freeze({
    title: 'Contact | Neryth',
    description: 'Request a conversation to explore Neryth and discuss your questions.',
    eyebrow: 'Contact',
    heading: 'Let’s evaluate whether Neryth fits your team.',
    intro: 'Start with a short email and do not include confidential or personal information.',
  }),
});

function enSector({ name, proofLine, imageKey = null, href }) {
  return Object.freeze({
    name,
    proofLine,
    imageKey,
    href,
  });
}

const enSectorAtlas = Object.freeze({
  default: enSector({ name: 'General', proofLine: 'Explore Neryth for maintenance teams.', href: '/en/solutions/#sector-default' }),
  maritime: enSector({ name: 'Maritime', proofLine: 'Explore the maritime approach.', href: '/en/solutions/#sector-maritime' }),
  aviation: enSector({ name: 'Aviation', proofLine: 'Explore the aviation approach.', href: '/en/solutions/#sector-aviation' }),
  manufacturing: enSector({ name: 'Manufacturing', proofLine: 'Explore the manufacturing approach.', href: '/en/solutions/#sector-manufacturing' }),
  facility: enSector({ name: 'Facility Management', proofLine: 'Explore the facility management approach.', href: '/en/solutions/#sector-facility' }),
  transportation: enSector({ name: 'Transportation', proofLine: 'Explore the transportation approach.', href: '/en/solutions/#sector-transportation' }),
  energy: enSector({ name: 'Energy', proofLine: 'Explore the energy approach.', href: '/en/solutions/#sector-energy' }),
  telecommunications: enSector({ name: 'Telecommunications', proofLine: 'Explore the telecommunications approach.', href: '/en/solutions/#sector-telecommunications' }),
  agriculture: enSector({ name: 'Agriculture', proofLine: 'Explore the agriculture approach.', href: '/en/solutions/#sector-agriculture' }),
  construction: enSector({ name: 'Construction', proofLine: 'Explore the construction approach.', href: '/en/solutions/#sector-construction' }),
  water: enSector({ name: 'Water and Wastewater', proofLine: 'Explore the water and wastewater approach.', href: '/en/solutions/#sector-water' }),
});

const enProduct = Object.freeze({
  kicker: 'Product areas',
  lead: 'A shared view of maintenance work.',
  modules: Object.freeze([
    Object.freeze({ name: 'Planning' }),
    Object.freeze({ name: 'Field' }),
    Object.freeze({ name: 'Team' }),
    Object.freeze({ name: 'Visibility' }),
  ]),
  ctaTitle: 'Evaluate how Neryth fits your team.',
  ctaBody: 'Contact us to discuss your needs without sharing confidential information.',
});

const enPricing = Object.freeze({
  badge: 'Pricing',
  scopeNote: 'Pricing is shared during the conversation.',
  factorsKicker: 'Evaluation',
  factorsTitle: 'Start by clarifying the fit.',
  factorsLead: 'We discuss your priorities and the product at a high level.',
  factors: Object.freeze([
    Object.freeze({ title: 'Need', body: 'Share the maintenance challenge at a high level.' }),
    Object.freeze({ title: 'Product', body: 'Explore whether Neryth fits your team.' }),
    Object.freeze({ title: 'Next step', body: 'If there is a fit, scope and pricing are shared clearly.' }),
  ]),
  ctaKicker: 'Next step',
  ctaTitle: 'Let’s evaluate Neryth together.',
  ctaBody: 'Request a conversation to discuss the product fit.',
  ctaLabel: 'Compose email',
});

const enResources = Object.freeze({
  introNote: 'A concise overview of Neryth.',
  routesKicker: 'Ways to explore',
  routesTitle: 'Start with the topic closest to your need.',
  routesLead: 'Product, solutions, and pricing.',
  routeLinks: Object.freeze([
    Object.freeze({ route: 'product', label: 'Product overview' }),
    Object.freeze({ route: 'solutions', label: 'Solutions' }),
    Object.freeze({ route: 'pricing', label: 'Pricing' }),
  ]),
  faqKicker: 'Frequently asked questions',
  faqTitle: 'Three short answers before evaluation.',
  faqs: Object.freeze([
    Object.freeze({ title: 'Who is Neryth for?', body: 'For teams that want to manage maintenance work in a shared workspace.' }),
    Object.freeze({ title: 'What if my sector is not listed?', body: 'We can evaluate the fit together in a conversation.' }),
    Object.freeze({ title: 'How can I get started?', body: 'Explore Neryth and request a conversation with our team.' }),
  ]),
});

const enAbout = Object.freeze({
  quoteLabel: 'Product approach',
  quote: 'Maintenance work should be clear for the whole team.',
  quoteCaption: 'A Neryth product principle',
  principlesKicker: 'Three product principles',
  principlesTitle: 'Focused, useful, team centred.',
  principlesLead: 'We build around the daily work of maintenance teams.',
  principles: Object.freeze([
    Object.freeze({ title: 'Close to daily work', body: 'Start with the work itself.' }),
    Object.freeze({ title: 'Clear and understandable', body: 'Reduce unnecessary complexity.' }),
    Object.freeze({ title: 'Team centred', body: 'Support a shared view of maintenance work.' }),
  ]),
  ctaKicker: 'Evaluate the product',
  ctaTitle: 'Explore the product.',
  ctaBody: 'Let’s discuss how Neryth could help your team.',
  ctaLabel: 'Compose email',
});

const enContact = Object.freeze({
  primaryCta: 'Compose email',
  draftKicker: 'Email draft',
  draftTitle: 'A short summary is enough.',
  draftBody: 'The link opens a draft you can edit in your own email application.',
  prompts: Object.freeze(['Sector', 'General maintenance need']),
  note: 'Do not include confidential information, personal data, asset identifiers, or incident details.',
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
      eyebrow: 'Maintenance operations',
      title: 'Maintenance operations shaped around your sector.',
      body: 'Make maintenance work clearer and more organised for your teams.',
      primary: 'Request a conversation',
      secondary: 'Explore Neryth',
    }),
    field: Object.freeze({ title: 'A clearer view for maintenance teams.', items: ['Planning', 'Field', 'Visibility'] }),
    sectors: Object.freeze({ title: 'Explore supported sectors.', atlasTitle: 'Find your sector.', featured: ['Maritime', 'Aviation', 'Manufacturing', 'Energy', 'Water and Wastewater'] }),
    proof: Object.freeze({ title: 'Explore the product.', body: 'Review Neryth at your own pace.', items: Object.freeze(['Planning', 'Field', 'Visibility']) }),
    closing: Object.freeze({ title: 'Evaluate how Neryth fits your team.', primary: 'Compose email', secondary: 'Explore Neryth' }),
  }),
  nav: Object.freeze({ product: 'Product', sectors: 'Solutions', pricing: 'Pricing', resources: 'Resources', about: 'About', login: 'Log in', contact: 'Request a conversation', menu: 'Open menu', close: 'Close menu', navigationLabel: 'Main navigation', drawerLabel: 'Mobile navigation', languageLabel: 'Language selection' }),
  footer: Object.freeze({ statement: 'A clearer workspace for maintenance teams.', emailLabel: 'Email the team', email: 'sales@neryth.com', copyright: 'Neryth | 2026', note: 'Explore the product and supported sectors.' }),
  actions: Object.freeze({ learnMore: 'Explore the product', contact: 'Compose email', appLogin: 'Log in to Neryth' }),
  pages: enPages,
});
