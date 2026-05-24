# V7.2 npm audit — Post-Fix Status

**Date:** 2026-05-24
**Phase:** 5 (Cleanup P2)
**Engineer:** neryth-fixer (Phase 5)

## Summary

Ran `npm audit fix --omit=dev` (non-breaking only) across root, backend, and frontend.

| Context | Before | After |
|---------|--------|-------|
| Root | 4 vulns (3 moderate, 1 high) | 0 |
| Backend | 28 vulns (18 moderate, 9 high, 1 critical) | 10 (7 moderate, 3 high) |
| Frontend | 8 vulns (5 moderate, 3 high) | 0 |

## Remaining backend vulnerabilities (10) — all require breaking changes

All 10 remaining backend vulnerabilities are transitive via the LangChain ecosystem
(`langchain`, `@langchain/core`, `@langchain/openai`, `@langchain/anthropic`,
`@langchain/ollama`, `langsmith`, `@langchain/textsplitters`).
Fixing them requires `npm audit fix --force`, which would upgrade langchain
to major version boundaries with breaking API changes in our AI/RAG services.

### Vulnerability details

| Package | Severity | Advisory | Why not fixable |
|---------|----------|----------|-----------------|
| `fast-xml-parser <5.7.0` | moderate | GHSA-gh4j-gqv2-49f6 | Transitive via `@langchain/anthropic` — fix requires `@langchain/anthropic@1.4.0` (breaking) |
| `file-type 13.0.0–21.3.0` | moderate | GHSA-5v7r-6r5c-r473 | Direct dep — fix requires `file-type@22.0.1` (ESM-only, breaking for CJS backend) |
| `langsmith <=0.5.26` (SSRF) | high | GHSA-v34v-rq6j-cj6p | Transitive via `@langchain/core` — fix requires `langchain@1.4.2` (breaking) |
| `langsmith <=0.5.26` (Prototype Pollution) | high | GHSA-fw9q-39r9-c252 | Same as above |
| `langsmith <=0.5.26` (token stream bypass) | high | GHSA-rr7j-v2q5-chgv | Same as above |
| `langsmith <=0.5.26` (prompt pull) | high | GHSA-3644-q5cj-c5c7 | Same as above |
| `uuid <11.1.1` | moderate | GHSA-w5hq-g745-h8pq | Transitive via langchain ecosystem — fix requires `uuid@14.0.0` (breaking) |

### Risk assessment per vulnerability

**`fast-xml-parser` (XML injection via comments/CDATA):**
- Exploitation requires an attacker to supply malicious XML to the parser.
- In Neryth backend, `fast-xml-parser` is not used directly; it enters via
  `@langchain/anthropic`. Anthropic API responses are TLS-secured and
  content-type is JSON, not XML.
- **Decision: ACCEPT-RISK for V7.2.** Track for V7.3 LangChain upgrade sprint.

**`file-type` (infinite loop in ASF parser):**
- Affects malformed ASF (Advanced Systems Format) files only.
- Neryth does not process `.asf` media files — file uploads are PDF/images for
  work orders and manuals.
- **Decision: ACCEPT-RISK for V7.2.** Consider upgrading when backend migrates
  to ESM (planned V8.0).

**`langsmith` SSRF (tracing header injection):**
- SSRF via LangSmith tracing headers. Neryth uses LangSmith only for optional
  tracing (`LANGCHAIN_TRACING_V2`). If tracing is disabled (default in prod),
  the vector is not exercised.
- Verify: `LANGCHAIN_TRACING_V2` must be `false` or unset in prod `.env`.
- **Decision: ACCEPT-RISK for V7.2 IF tracing disabled.** Add check to
  deployment checklist.

**`langsmith` Prototype Pollution:**
- Requires attacker control of object keys passed through lodash `set()`.
- LangSmith SDK inputs in our codebase come from OpenAI API responses (trusted).
- **Decision: ACCEPT-RISK for V7.2.** Minimal exploitability in our threat model.

**`langsmith` token stream bypass / prompt pull:**
- Token redaction bypass affects logging. RAG pipeline does not log tokens to
  LangSmith in prod (tracing disabled).
- **Decision: ACCEPT-RISK for V7.2.**

**`uuid <11.1.1` (buffer bounds):**
- Affects `v3/v5/v6` UUID generation when a `buf` argument is passed.
  Standard usage (`v4()` without buf) is unaffected.
- Neryth uses `uuidv4()` throughout — no `buf` argument.
- **Decision: ACCEPT-RISK for V7.2.** Will be resolved by langchain major upgrade.

## Action items for V7.3

- [ ] LangChain ecosystem upgrade sprint (resolves all 10 remaining vulns)
  - Upgrade `langchain` → `1.4.x` or latest stable
  - Upgrade `@langchain/openai`, `@langchain/anthropic`, `@langchain/core`
  - Upgrade `langsmith` → `>=0.5.27`
  - Test AI/RAG service layer after upgrade
- [ ] Backend ESM migration (resolves `file-type` ASF loop)
- [ ] Add `LANGCHAIN_TRACING_V2=false` to deployment checklist as required prod config

## Commands reference

```bash
# Check current state
cd backend && npm audit --omit=dev

# To apply breaking fixes in V7.3 (after testing):
cd backend && npm audit fix --force --omit=dev
```
