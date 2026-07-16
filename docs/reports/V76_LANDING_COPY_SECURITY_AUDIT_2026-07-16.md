# Neryth V7.6 landing copy and security audit

Date: 2026-07-16
Branch: `landing_page_write_sec`
Scope: public landing source, generated release, browser-side runtime, release
policy, and the production landing boundary. Authenticated application and
infrastructure changes are outside this change set.

## Executive verdict

The initial landing client had no confirmed exposed credential, customer data,
exploitable DOM XSS sink, open redirect, third-party tracker, unsafe web form,
source map, or high/critical npm advisory. Its primary confidentiality risk was
strategic disclosure: the copy joined product structure, workflows, operational
examples, access model, sector terminology, and maturity caveats into a useful
blueprint for competitors and social engineering.

The initial release is therefore classified as:

| Dimension | Initial state | Reason |
|---|---|---|
| Confidentiality | HOLD | Excessive product/security-posture disclosure and a public build marker |
| Integrity | GREEN with assurance gaps | Strict static release policy, but live-edge headers are not part of the canonical local gate |
| Availability | YELLOW | Static and immutable assets are strong; HTML edge-cache and throttling evidence remains external |

## Audit method

The review covered:

- all canonical Turkish and English landing sources and shared layout metadata;
- generated public HTML, CSS, JavaScript, images, fonts, manifests, robots, and
  sitemap artifacts;
- source-to-generated parity and public artifact allowlists;
- secret, local-path, private-file, source-map, debug, metadata, and provenance
  leakage;
- HTML/URL escaping, dangerous DOM sinks, executable injection, open redirects,
  external origins, forms, browser storage, service workers, and trackers;
- contact-link data minimisation and legal-publication boundaries;
- CSP and security-header assumptions at the local and production boundaries;
- cache/availability posture and dependency advisory state;
- public wording that reveals exact implementation, workflow, role, threshold,
  identifier, or roadmap details.

The audit separates remote exploitability from information disclosure. A static
page can be free of code execution defects and still disclose too much.

## Material initial findings

| ID | Severity | Finding | Remediation in this branch |
|---|---:|---|---|
| LS-01 | High | Public copy exposed a joined operational/product blueprint | Replace with outcome-level copy and short headings |
| LS-02 | High | FAQ exposed access-model and unfinished security/maturity boundaries | Remove architectural and roadmap answers |
| LS-03 | Medium | `.generated-by-neryth-landing` was emitted beneath the public root | Remove marker emission and its dotfile exception |
| LS-04 | Medium | Contact copy called email a safe channel and invited operational detail | Request only a general need and prohibit sensitive detail |
| LS-05 | Medium | Live header audit is separate from the canonical local quality gate | Record as production release evidence requirement |
| LS-06 | Medium | HTML cache/throttling controls are not evidenced by the repository gate | Record as edge-configuration follow-up |
| LS-07 | Low | Public asset comments expose version/implementation labels | Minimise where safely possible; no source maps are emitted |
| LS-08 | Low | Named founders and functions increase impersonation surface | Reduce role detail; owner accepts or removes names separately |
| LS-09 | Low | Duplicate-looking local files create source-governance ambiguity | Preserve user-owned files and keep them out of build/release inputs |

## Copy disclosure boundary

The public site may state the product category, supported sector names,
high-level outcomes, pricing approach, and a contact route. It must not disclose
exact role counts, permission mechanics, module sequencing, provider/model or
storage details, retrieval behavior, export internals, thresholds, sample
identifiers, fake KPI values, unresolved security commitments, or integration
roadmap boundaries.

The following language is release-blocking in public copy:

- demo/sample/illustrative/synthetic data disclaimers in either language;
- public architecture/provider terms and access-control internals;
- exact sector/role-count claims and operational implementation narration;
- prose em/en dashes and AI-style spaced hyphen punctuation;
- mailto language that implies confidentiality guarantees or asks for sensitive
  operational content.

## Disclosure reduction

The seven canonical route bodies were measured against branch base
`2e0423a`. The working branch reduces them from 9,454 to 3,400 words and from
130,074 to 50,527 bytes. That is a 64% word reduction and a 61% byte reduction.
The reduction comes from deleting explanatory tours, simulated operational
records, detailed sector matrices, implementation FAQs, and repeated process
narration rather than hiding the same material with CSS or client-side state.

The public home and product routes now use short outcome and category headings.
Pricing is limited to a fit conversation, and the supporting routes keep only
the minimum context needed to understand the product category or contact the
team. Canonical public copy contains no prose em/en dash or spaced-hyphen
construction.

## Positive controls retained

- The landing is static and same-origin. It has no user-submitted form,
  analytics, browser storage, service worker, or runtime third-party request.
- Public URLs, attributes, inline scripts, CSS URLs, and JavaScript sinks are
  fail-closed through the release scanner.
- Runtime assets are content-hashed and public binary paths are allowlisted.
- Private legal/media sources, local paths, secret patterns, source maps, debug
  calls, unsafe redirects, and unapproved origins are release-blocked.
- Gateway redirects have fixed destinations, and contact links are constructed
  through a fixed encoded mailto helper.
- Legal/security pages remain unpublished until their reviewed evidence is
  approved.

## Verification record

The final branch gate completed successfully:

| Check | Result |
|---|---|
| `npm run quality:landing` | PASS |
| Landing unit tests | 178 passed, 0 failed |
| Playwright browser matrix | 126 passed, 0 failed |
| Build and release verification | PASS; legal/media routes remain intentionally closed |
| SEO | PASS; 14 pages and 14 sitemap URLs |
| Performance budget | PASS; HTML 4,255 B, CSS 9,870 B, JS 2,270 B Brotli; first viewport 499,651 B |
| Copy-gate hardening | Multiple TDD red/green rounds; final unit suite 178/178 and independent security review PASS with no P0/P1/P2 finding |
| Generated disclosure scan | 0 marker files, 0 banned-copy lines, 0 visible prose-dash lines, 0 secret/local-path/source-map/dangerous-sink lines |
| Generated external hosts | Only `neryth.com`, `app.neryth.com`, and the sitemap namespace |
| Dependency audit | `npm audit --audit-level=high`: 0 vulnerabilities |
| Live header audit | `https://neryth.com/tr/`: PASS, HTTP 200, 0 findings |
| Patch hygiene | `git diff --check`: PASS |

The regression scanner is fail-closed for public release artifacts. It decodes
HTML entities, CSS escapes, JavaScript escapes, Unicode normalization and
default-ignorable characters before matching. It also joins inline text nodes,
keeps `noscript` text visible to policy, separates block text nodes, checks
visible letter-to-letter dash punctuation without rejecting numeric ranges, and
uses separate public-release and authoring-source entry points. The public build
marker and its dotfile policy exception have been removed.

## Remediated CIA verdict

| Dimension | Branch state | Reason |
|---|---|---|
| Confidentiality | GREEN for reviewed static artifacts | Strategic blueprint, maturity FAQ, simulated records, sensitive-detail solicitation, and public marker removed; generated leak scan is clean |
| Integrity | GREEN locally, production evidence pending | Deterministic build, strict artifact manifest, normalized security scanner, same-origin runtime, and full local browser gate pass |
| Availability | YELLOW | Static hashed assets remain strong; edge HTML cache, stale-response, bot, and throttling policy are external to this branch |

No confirmed exploitable vulnerability was found in the reviewed landing client.
The material risks were information disclosure and assurance gaps. The branch is
technically ready for landing publication, while the legal/media route set
correctly remains on HOLD until its separate evidence and approval requirements
are satisfied.

## Residual production boundaries

This branch does not modify Caddy, Cloudflare, production deployment state, or
the legal publication decision. Before release, production evidence should
include the live CSP/HSTS/frame/referrer/permissions/cache header set, 404
behavior for forbidden paths, absence of the former marker URL, and the expected
edge bot/rate-limit policy. The current production site remains unchanged until
an explicit deploy is approved. As a result, the old public copy and former
marker can remain reachable in production until this branch is deployed. The
2026-07-16 live check returned HTTP 200 for `/tr/`, HTTP 200 for the former
marker path, and HTTP 404 for `/.env`. The live header scanner passed with zero
findings, but that confirms the current edge configuration rather than this
undeployed branch artifact.

Named founder exposure remains an explicit social-engineering trade-off. Public
CSS and JavaScript retain some non-sensitive structural comments, but no source
maps, secrets, local paths, debug calls, network clients, or implementation
provider names are published. Duplicate-looking untracked `* 2.*` files were
excluded from the canonical build and deliberately left untouched because they
are user-owned working-tree material.
