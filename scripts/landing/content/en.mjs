const enPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth — Facility-level maintenance operations',
    description: 'Work orders, preventive maintenance, stock, manuals, and reports in one workspace shaped by each facility’s sector preset and role permissions.',
    eyebrow: 'Maintenance operations',
    heading: 'Maintenance operations shaped around each facility’s sector.',
    intro: 'Work orders, preventive maintenance, stock, manuals, and reports share one workspace; the view and permissions follow each facility’s sector preset.',
  }),
  product: Object.freeze({
    title: 'Product — Neryth maintenance workflows',
    description: 'Explore core maintenance workflows from work orders to reporting, alongside modules that depend on the facility’s sector.',
    eyebrow: 'Product',
    heading: 'Core maintenance workflows, in one platform.',
    intro: 'Work orders, preventive maintenance, checklists, stock, manuals, and reports work within one system of record.',
  }),
  solutions: Object.freeze({
    title: 'Solutions — Neryth sector presets',
    description: 'Explore the terminology and starting context Neryth provides at facility level for 11 sectors.',
    eyebrow: 'Solutions · 11 sectors',
    heading: 'A sector-aware starting point for every facility.',
    intro: 'A sector preset provides a starting point for facility terminology and relevant work context while the core record discipline remains consistent.',
  }),
  pricing: Object.freeze({
    title: 'Pricing — Neryth private beta',
    description: 'Private-beta pricing is assessed using facility count, operating scope, and rollout needs.',
    eyebrow: 'Pricing',
    heading: 'Pricing is defined during the private beta.',
    intro: 'Private-beta pricing is defined case by case using facility count, operating scope, and rollout needs.',
  }),
  resources: Object.freeze({
    title: 'Resources — Evaluate Neryth',
    description: 'Short links to the product overview, sector matrix, private-beta pricing status, and frequently asked questions.',
    eyebrow: 'Resources',
    heading: 'Clear resources for evaluating Neryth.',
    intro: 'Review the product scope, sector presets, and private-beta approach through the pages already available here.',
  }),
  about: Object.freeze({
    title: 'About — Neryth record discipline',
    description: 'Neryth focuses on helping maintenance teams share one system of record while preserving facility, role, and sector context.',
    eyebrow: 'About',
    heading: 'A more consistent system of record for maintenance operations.',
    intro: 'Neryth is designed so field records, planning, and operational views share the same context.',
  }),
  contact: Object.freeze({
    title: 'Contact — Neryth private beta',
    description: 'Share one maintenance scenario from your facility and evaluate Neryth with an approximately 20-minute product walkthrough target.',
    eyebrow: 'Contact',
    heading: 'Evaluate Neryth with a scenario from your facility.',
    intro: 'Share your sector, facility count, and the maintenance scenario you want to examine through an email draft.',
  }),
});

const enUniversalCapabilities = Object.freeze([
  Object.freeze({ id: 'WORK_ORDERS', label: 'Work orders' }),
  Object.freeze({ id: 'CHECKLIST', label: 'Checklists' }),
  Object.freeze({ id: 'INVENTORY', label: 'Inventory' }),
  Object.freeze({ id: 'MANUALS', label: 'Manuals' }),
]);

const enSectorModuleLabels = Object.freeze({
  FLEET: 'Fleet',
  CERTIFICATES: 'Certificates',
  SURVEYS: 'Surveys',
  COMPLIANCE: 'Compliance',
});

const sectorAvailability = Object.freeze({ universal: 'all-sectors', sectorDependent: 'sector-dependent' });

function enSector({ name, proofLine, terms, moduleIds = [], imageKey = null, href }) {
  return Object.freeze({
    name,
    proofLine,
    terms: Object.freeze(terms),
    universalCapabilities: enUniversalCapabilities,
    sectorDependentModules: Object.freeze(moduleIds.map((id) => Object.freeze({ id, label: enSectorModuleLabels[id] }))),
    availability: sectorAvailability,
    imageKey,
    href,
  });
}

const enSectorAtlas = Object.freeze({
  default: enSector({ name: 'Default', proofLine: 'A starting context using general facility, asset, and work-order terminology.', terms: ['Facility', 'Asset', 'Work order'], href: '/en/solutions/#sector-default' }),
  maritime: enSector({ name: 'Maritime', proofLine: 'Facility context using vessel, equipment, job, and crew terminology.', terms: ['Vessel', 'Job', 'Crew'], moduleIds: ['FLEET', 'CERTIFICATES', 'SURVEYS', 'COMPLIANCE'], href: '/en/solutions/#sector-maritime' }),
  aviation: enSector({ name: 'Aviation', proofLine: 'Facility context using aircraft, component, task, and mechanic terminology.', terms: ['Aircraft', 'Task', 'Mechanic'], moduleIds: ['FLEET', 'CERTIFICATES', 'COMPLIANCE'], href: '/en/solutions/#sector-aviation' }),
  manufacturing: enSector({ name: 'Manufacturing', proofLine: 'Facility context using plant, production-line, and machine terminology.', terms: ['Plant', 'Production line', 'Machine'], href: '/en/solutions/#sector-manufacturing' }),
  facility: enSector({ name: 'Facility Management', proofLine: 'Facility context using property, zone, asset, and work-order terminology.', terms: ['Property', 'Zone', 'Asset'], href: '/en/solutions/#sector-facility' }),
  transportation: enSector({ name: 'Transportation', proofLine: 'Facility context using vehicle, system, service-order, and mechanic terminology.', terms: ['Vehicle', 'Service order', 'Mechanic'], moduleIds: ['FLEET'], href: '/en/solutions/#sector-transportation' }),
  energy: enSector({ name: 'Energy', proofLine: 'Facility context using station, unit, equipment, and field-engineer terminology.', terms: ['Station', 'Unit', 'Field engineer'], moduleIds: ['CERTIFICATES', 'COMPLIANCE'], href: '/en/solutions/#sector-energy' }),
  telecommunications: enSector({ name: 'Telecommunications', proofLine: 'Facility context using site, network, equipment, and field-tech terminology.', terms: ['Site', 'Network', 'Field tech'], href: '/en/solutions/#sector-telecommunications' }),
  agriculture: enSector({ name: 'Agriculture', proofLine: 'Facility context using farm, section, equipment, and operator terminology.', terms: ['Farm', 'Section', 'Operator'], href: '/en/solutions/#sector-agriculture' }),
  construction: enSector({ name: 'Construction', proofLine: 'Facility context using project-site, zone, equipment, and operator terminology.', terms: ['Project site', 'Zone', 'Operator'], href: '/en/solutions/#sector-construction' }),
  water: enSector({ name: 'Water & Wastewater', proofLine: 'Facility context using plant, process, equipment, and operator terminology.', terms: ['Plant', 'Process', 'Operator'], moduleIds: ['CERTIFICATES', 'COMPLIANCE'], href: '/en/solutions/#sector-water' }),
});

const enProduct = Object.freeze({
  kicker: 'Product scope',
  lead: 'Eight capability groups behind a maintenance record.',
  syntheticLabel: 'Synthetic demo data',
  proofStrip: Object.freeze(['11 sectors', '6 roles', '10 active UI languages', 'Private beta']),
  modules: Object.freeze([
    Object.freeze({ name: 'Work orders & SLA', title: 'Status and SLA targets in one record.', body: 'Opening details, priority, owner, status, and SLA target are tracked on the work order; notifications carry relevant changes to the team. Technician suggestions may use completed work history; assignment stays under user control.' }),
    Object.freeze({ name: 'Preventive maintenance', title: 'The plan stays connected to completed work.', body: 'Time, running hours, or manually entered meter values can support maintenance schedules; users record physical measurements.' }),
    Object.freeze({ name: 'Checklists', title: 'Field inputs share one structure.', body: 'Text, number, yes-no, dropdown, photo, and signature fields can be used together in the maintenance record.' }),
    Object.freeze({ name: 'Stock & BOM', title: 'Part usage keeps the asset context.', body: 'Stock records, asset bills of materials, and part movements on work orders are tracked in the same operations context.' }),
    Object.freeze({ name: 'Manuals & AI-assisted search', title: 'Relevant source context stays with the answer.', body: 'Search can use manual and document passages scoped to the facility, and relevant source context can be shown to the user.' }),
    Object.freeze({ name: 'Reports & export', title: 'Operations data becomes reviewable output.', body: 'Analytics and reporting views provide PDF, CSV, and JSON output for relevant data.' }),
    Object.freeze({ name: 'Mobile field tools', title: 'Field workflows in a responsive web interface.', body: 'The responsive web experience supports QR navigation to a record, photo capture, and photo upload.' }),
    Object.freeze({ name: 'Sector-dependent modules', title: 'Relevant capabilities follow the facility sector.', body: 'Fleet, certificate and compliance records, and surveys where applicable can be available by sector. The current certificate warning threshold is 30 days.' }),
  ]),
  proofTitle: 'Four product workflows, under user control.',
  proofLead: 'Every example below uses synthetic demo data.',
  proofTabs: Object.freeze([
    Object.freeze({ id: 'work-orders', label: 'Work orders', title: 'WO-DEMO-2041', body: 'Priority, status, owner, and SLA target appear in one synthetic work order record.' }),
    Object.freeze({ id: 'manual-assistant', label: 'Manual assistant', title: 'MAN-DEMO-001', body: 'A synthetic facility-scoped passage and its relevant source context are shown together.' }),
    Object.freeze({ id: 'checklist', label: 'Checklist', title: 'CHK-DEMO-118', body: 'Text, number, yes-no, dropdown, photo, and signature fields appear in the synthetic example.' }),
    Object.freeze({ id: 'reports', label: 'Reports', title: 'RPT-DEMO-032', body: 'PDF, CSV, and JSON options are shown for synthetic maintenance data.' }),
  ]),
  ctaTitle: 'Evaluate a scenario from your facility.',
  ctaBody: 'For a private-beta product walkthrough, share your sector, facility count, and maintenance scenario by email.',
});

const enPricing = Object.freeze({
  badge: 'Private beta',
  scopeNote: 'There is no public price table.',
  factorsKicker: 'Evaluation framework',
  factorsTitle: 'Scope is assessed through three core inputs.',
  factorsLead: 'Each evaluation is handled case by case within the current private-beta scope.',
  factors: Object.freeze([
    Object.freeze({ title: 'Facility count', body: 'The number and structure of facilities included in the evaluation.' }),
    Object.freeze({ title: 'Operating scope', body: 'The maintenance workflows and sector-dependent needs being examined.' }),
    Object.freeze({ title: 'Rollout needs', body: 'Starting data, user roles, and the order of adoption.' }),
  ]),
  ctaKicker: 'Private beta',
  ctaTitle: 'Share your facility context.',
  ctaBody: 'Create a short email draft so we can evaluate the scope together.',
  ctaLabel: 'Compose email',
});

const enResources = Object.freeze({
  introNote: 'Links on this page lead only to product content already available on this site.',
  routesKicker: 'Evaluation paths',
  routesTitle: 'Review the core scope in three short stops.',
  routesLead: 'Product capabilities, sector presets, and private-beta pricing status.',
  routeLinks: Object.freeze([
    Object.freeze({ route: 'product', label: 'Product overview' }),
    Object.freeze({ route: 'solutions', label: 'Sector matrix' }),
    Object.freeze({ route: 'pricing', label: 'Private-beta pricing status' }),
  ]),
  faqKicker: 'Frequently asked questions',
  faqTitle: 'Clear points before evaluation.',
  faqs: Object.freeze([
    Object.freeze({ title: 'What does private beta mean?', body: 'Product scope and the rollout approach are evaluated together for each facility scenario.' }),
    Object.freeze({ title: 'Where can I review product scope?', body: 'The product page shows eight capability groups and four synthetic example workflows.' }),
    Object.freeze({ title: 'How is a sector preset applied?', body: 'A preset is selected per facility, not per company, and provides a starting context for terminology.' }),
    Object.freeze({ title: 'How is pricing defined?', body: 'Facility count, operating scope, and rollout needs are handled case by case within the private beta.' }),
  ]),
});

const enAbout = Object.freeze({
  quoteLabel: 'Product approach',
  quote: 'A maintenance record should preserve the same facility context from field work to reporting.',
  quoteCaption: 'A Neryth product principle',
  principlesKicker: 'Three product principles',
  principlesTitle: 'The foundations of a consistent system of record.',
  principlesLead: 'Product decisions focus on preserving facility context, role boundaries, and practical field use.',
  principles: Object.freeze([
    Object.freeze({ title: 'Facility context', body: 'A sector preset and its terminology apply to each facility rather than the whole company.' }),
    Object.freeze({ title: 'Role boundaries', body: 'What users can view and change is separated according to their responsibilities.' }),
    Object.freeze({ title: 'Records begin in the field', body: 'Manually entered measurements, photos, and signatures remain part of the maintenance record.' }),
  ]),
  ctaKicker: 'Evaluate the product',
  ctaTitle: 'Start with your own facility scenario.',
  ctaBody: 'Use an approximately 20-minute product walkthrough target to examine one maintenance scenario together.',
  ctaLabel: 'Compose email',
});

const enContact = Object.freeze({
  primaryCta: 'Compose email',
  draftKicker: 'Email draft',
  draftTitle: 'Three short details are enough.',
  draftBody: 'The link opens a draft you can edit in your own email application.',
  prompts: Object.freeze(['Sector', 'Number of facilities', 'Maintenance scenario to examine']),
  note: 'The product walkthrough targets approximately 20 minutes; the scope can vary with the facility scenario.',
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
      eyebrow: '11 sectors · 6 roles · Private beta',
      title: 'Maintenance operations shaped around each facility’s sector.',
      body: 'Work orders, preventive maintenance, stock, manuals, and reports share one workspace; the view and permissions follow each facility’s sector preset.',
      primary: 'Request a private-beta demo',
      secondary: 'Explore the product',
    }),
    field: Object.freeze({ title: 'Value stays visible in the maintenance context.', items: ['Sector-aware setup', 'Traceable record', 'Mobile, QR, and photo support'] }),
    sectors: Object.freeze({ title: '11 sectors, with facility-level presets.', atlasTitle: 'Facility contexts across 11 sectors.', featured: ['Maritime', 'Aviation', 'Manufacturing', 'Energy', 'Water & Wastewater'] }),
    workOrder: Object.freeze({ title: 'One work order, one record chain.', states: ['Work order opened', 'SLA target visible', 'Checklist fields completed', 'Photo added to the record', 'Report output created'] }),
    ai: Object.freeze({ title: 'Manual and document context stays visible.', citation: 'MAN-DEMO-001 · Synthetic source context' }),
    trust: Object.freeze({ title: 'Facility and role permissions stay visible.', items: ['Company', 'Facility', 'Role'] }),
    proof: Object.freeze({ title: 'Private beta, evaluated case by case.', body: 'Facility count, operating scope, and rollout needs are considered together.', items: Object.freeze(['11 sectors', '6 roles', '10 active UI languages', 'Private beta']) }),
    closing: Object.freeze({ title: 'Discuss your facility scenario in an approximately 20-minute product walkthrough.', primary: 'Compose email', secondary: 'Explore the product' }),
  }),
  nav: Object.freeze({ product: 'Product', sectors: 'Solutions', security: 'Permission boundary', pricing: 'Pricing', resources: 'Resources', about: 'About', login: 'Log in', demo: 'Request demo', menu: 'Open menu', close: 'Close menu', navigationLabel: 'Main navigation', drawerLabel: 'Mobile navigation', languageLabel: 'Language selection' }),
  footer: Object.freeze({ statement: 'Maintenance operations with facility-level sector presets. Private beta.', emailLabel: 'Email the team', email: 'sales@neryth.com', copyright: 'Neryth · 2026', note: 'Product scope is evaluated together with the facility scenario.' }),
  actions: Object.freeze({ learnMore: 'Explore the product', contact: 'Compose email', appLogin: 'Log in to Neryth' }),
  pages: enPages,
});
