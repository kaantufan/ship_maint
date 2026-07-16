# Remaining AI Privacy Task Report

## Commit identity

- Base SHA: `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`
- Branch: `codex/remaining-ai-privacy`
- Final commit SHA: `HEAD` (the immutable SHA is returned in the task handoff; a commit cannot embed its own hash)

## Provider call-site inventory

| Call site | Provider-bound data classes | Tenant/facility scope | Retention implication | Local-provider policy |
|---|---|---|---|---|
| `chatService.chat` -> `model.invoke` | Static system instructions, current user text, the latest 20 user/assistant messages, and assembled RAG document context | Conversation reads use the tenant client for `companyId` and require the same `userId`; RAG requires `facilityId`, validates an active facility in the tenant, and searches by both `companyId` and `facilityId` | Neryth continues to store the original conversation and provider answer in the existing tenant-scoped conversation record. Only the outbound copy is minimized. An external provider can retain only the minimized payload according to its own policy | OpenAI and Anthropic use `external-masked`. Ollama uses `local-ollama` only when the configured base URL is a literal loopback endpoint; remote/private/unspecified Ollama is `external-masked` |
| `chatService.streamChat` -> `model.stream` | Same classes as non-streaming chat | Same tenant client, user ownership, required RAG facility validation, and company/facility vector filters | Same as non-streaming chat | Same explicit chat policy |
| `embeddingService.generateEmbedding` -> `model.embedQuery` | RAG search query text, including possible user-entered PII or secrets | `ragPipeline.searchVectors` validates the facility in the tenant before embedding, then retains the existing SQL filters for `companyId` and `facilityId` | External providers receive the minimized query. Neryth stores only the returned vector in this path | The configured provider is classified by its actual embedding destination and Ollama base URL. Caller-supplied/custom models default to external masking unless accompanied by an opaque module-issued policy |
| `embeddingService.generateEmbeddingsBatch` -> `model.embedDocuments` | Document chunks, including manuals, operational identifiers, and possible embedded PII or credentials | Ingestion validates the document's canonical tenant/facility or an active manual-source facility; stored rows retain unchanged `companyId` and `facilityId` fields | External providers receive minimized chunks. The original document chunk remains in Neryth's tenant/facility-scoped vector row so maintenance citations and semantics are unchanged | Same destination-aware policy, including Anthropic's OpenAI/Ollama selection and loopback verification |
| `aiProviderService.checkProviderHealth` -> `embeddingModel.embedQuery` | Static literal `health check`; no tenant, facility, user, prompt, or document data | Not tenant-scoped because no tenant data is sent | No application content is exposed | Uses the configured embedding backend |
| Legacy `ollamaService` -> `/api/embed` and `/api/chat` | Text, system prompts, and message arrays passed by a caller | No production callers/imports were found; active exports route through `embeddingService`/`chatService` instead | The dormant path now applies the same boundary before `fetch`; its failure logs contain no provider/body/error text | Only a verified loopback base URL bypasses masking; remote/private Ollama is external-masked |

Factories in `aiProviderService` construct provider clients but do not transmit prompts or document content. Repository-wide import/call searches found no other active LangChain/OpenAI/Anthropic chat or embedding transmission sites.

## Files changed and design decisions

- `backend/src/services/ai/providerDataBoundary.ts`
  - Added the single provider egress boundary used by chat and embeddings.
  - Applies NFKC compatibility normalization, removes Unicode format characters such as zero-width separators, normalizes controls, and caps every payload at a validated maximum without splitting Unicode code points.
  - Masks high-confidence emails, labeled/international/North-American phone numbers, full Basic/Bearer authorization values, JWTs, known API-token formats, quoted JSON credentials, common AWS/database/cache environment credentials, and generic credential-shaped assignments.
  - Parses credential assignments with matching quote-type and backslash-escape awareness. A matching quote closes only before a trustworthy assignment boundary (`end`, whitespace, comma, semicolon, `}`, or `]`); embedded/premature quotes remain inside the masked value. An unclosed value masks fail-safe through the payload end or raw-newline boundary.
  - Uses HMAC-SHA256 with a random per-process key to create stable, non-reversible placeholders. No value-to-placeholder map is retained or persisted.
  - Issues frozen policies tracked in a private `WeakSet`; forged, cloned, or mutated policy objects are rejected before transmission.
  - Makes the Ollama bypass explicit as `local-ollama` only for configured `localhost`, `127.0.0.0/8`, or `::1` HTTP(S) endpoints; all remote/private/unspecified destinations are `external-masked`.
- `backend/src/services/ai/chatService.ts`
  - Applies the boundary to the system/RAG prompt, current user text, and stored user/assistant history in both invoke and streaming flows.
  - Passes the actual configured Ollama base URL into policy resolution rather than trusting the provider name alone.
  - Keeps the original user message and provider response in the existing conversation record, preserving product and citation behavior.
  - Replaced provider/error text in logs, cost-failure inputs, and thrown errors with content-free event codes/messages.
- `backend/src/services/ai/embeddingService.ts`
  - Applies the boundary to query embeddings and every non-empty document chunk immediately before `embedQuery`/`embedDocuments`.
  - Explicitly resolves Anthropic's embedding destination and passes the actual Ollama base URL into loopback verification.
  - Treats every caller-supplied embedding model as external by default; a local exception requires an opaque module-issued policy.
  - Keeps chunk content unchanged for tenant/facility-scoped storage while only minimizing the outbound copy.
  - Replaced provider error echoes with stable content-free errors and aggregate metadata.
- `backend/src/services/ai/ragPipeline.ts`
  - Removed raw `query.substring(0, 100)` logging.
  - Added content-free provider, length, result-count, company, and facility diagnostics.
  - Preserved active-facility validation and the exact company/facility/document SQL filters.
  - Removed raw error messages from ingestion, storage, search, and stats paths where document/query content could be reflected.
- `backend/src/services/ai/ollamaService.ts`
  - Routed the dormant direct `fetch` implementation through the same boundary for embeddings, system prompts, and every chat message.
  - Replaced reflected exception metadata with constant content-free warnings.
  - Kept its existing local semaphore intact so the limiter branch can reconcile the queue implementation without discarding privacy preparation.
- `backend/src/services/ai/providerDataBoundary.test.ts`
  - Covers all masking classes, Unicode/Cf obfuscation, stable placeholders, code-point-safe caps, maintenance terminology, verified loopback versus remote/private Ollama, Anthropic embedding destination, and forged/mutated policy rejection.
- `backend/src/services/ai/chatService.test.ts`
  - Proves current text, history, RAG context, invoke, and streaming payloads are minimized externally; local Ollama is explicit; errors and logger calls do not contain sentinels; RAG scope arguments remain unchanged.
- `backend/src/services/ai/embeddingService.test.ts`
  - Proves external query/chunk masking, configured loopback and remote Ollama behavior, Anthropic destination trust context, custom-model fail-closed defaults, explicit opaque local policy, maintenance identifier preservation, and content-free errors/logs.
- `backend/src/services/ai/ragPipeline.test.ts`
  - Proves failed vector searches do not log or throw raw query content while existing facility filter tests remain green.
- `backend/src/services/ai/ollamaService.test.ts`
  - Proves the dormant direct client masks remote Ollama input, preserves only loopback input, and never reflects provider errors or submitted content into warnings.

`backend/src/config/logger.ts` was reviewed but did not require a broad global behavior change because all active provider-bound catch paths now avoid passing content-bearing errors to the logger.

## Failure modes handled

- Unknown or forged provider/local policies fail before a provider call.
- Frozen module-issued policies prevent callers from cloning or mutating an external destination into a local bypass.
- A provider name alone cannot grant local trust; only a verified loopback Ollama base URL can bypass masking.
- Custom embedding transports fail closed to external masking unless given an opaque module-issued policy.
- Invalid or non-positive length limits fail closed.
- Compatibility forms, zero-width format characters, and control characters cannot bypass matching or cross the provider boundary unchanged.
- Quote delimiters and escape sequences cannot expose a credential suffix; malformed/unclosed quoted values fail closed without echoing the candidate secret.
- Truncation counts Unicode code points and does not leave a dangling surrogate.
- Sensitive values repeated across current text, history, and context receive the same process-lifetime placeholder without a reversible mapping.
- External provider exceptions that include submitted text are converted to content-free application errors and logs.
- Rate-limit errors retain their code/provider but receive a constant safe message.
- Empty embedding inputs preserve the existing zero-vector/empty behavior.
- Operational identifiers and maintenance terms remain unchanged unless they match a high-confidence PII/secret class.
- Tenant client usage, user ownership checks, canonical document facility checks, active-facility validation, and vector `companyId` + `facilityId` filters remain unchanged.

## Verification

Commands were run from `/private/tmp/neryth-remaining-privacy` or its `backend` directory.

1. Baseline focused suite before edits:

   ```bash
   npx vitest run src/services/ai/chatService.test.ts src/services/ai/ragPipeline.test.ts src/services/ai/embeddingService.test.ts src/__tests__/integration/ai-rag-security.test.ts
   ```

   Exit `0`: 4 files, 98 tests passed.

2. Isolated dependency installation:

   ```bash
   cd backend && npm ci
   ```

   Exit `0`: 1,009 packages installed, 0 audit vulnerabilities. This avoided generating Prisma artifacts inside the user's dirty worktree.

3. Final focused security suite:

   ```bash
   cd backend && npx vitest run \
     src/services/ai/providerDataBoundary.test.ts \
     src/services/ai/chatService.test.ts \
     src/services/ai/ragPipeline.test.ts \
     src/services/ai/embeddingService.test.ts \
     src/__tests__/integration/ai-rag-security.test.ts
   ```

   Exit `0`: 5 files, 121 tests passed.

4. Backend typecheck:

   ```bash
   cd backend && npx tsc --noEmit
   ```

   Exit `0`, no diagnostics.

5. Backend lint:

   ```bash
   cd backend && npm run lint -- --quiet
   ```

   Exit `0`, no diagnostics.

6. Backend production build:

   ```bash
   cd backend && npm run build
   ```

   Exit `0`; TypeScript build completed without diagnostics.

7. Diff hygiene:

   ```bash
   git diff --check
   ```

   Exit `0`.

8. Direct legacy Ollama boundary regression:

   ```bash
   cd backend && npx vitest run src/services/ai/ollamaService.test.ts
   ```

   Exit `0`: 1 file, 3 tests passed. A subsequent `npx tsc --noEmit`, `npm run lint -- --quiet`, and `git diff --check` all exited `0`.

9. Final combined regression and build gate:

   ```bash
   cd backend && npx vitest run \
     src/services/ai/providerDataBoundary.test.ts \
     src/services/ai/chatService.test.ts \
     src/services/ai/ragPipeline.test.ts \
     src/services/ai/embeddingService.test.ts \
     src/services/ai/ollamaService.test.ts \
     src/__tests__/integration/ai-rag-security.test.ts
   npx tsc --noEmit
   npm run lint -- --quiet
   npm run build
   git diff --check
   ```

   Exit `0`: 6 files, 131 tests passed; typecheck, lint, production build, and diff hygiene were clean.

## Self-review findings and fixes

- Independent review found the original quoted-credential regex treated either quote type as a terminator and did not understand escapes, allowing apostrophes or escaped quotes to expose a suffix. A follow-up review also proved that an unescaped same-type quote followed immediately by more value characters could close prematurely. Replaced the regex with a quote-type-aware scanner that accepts closing quotes only at trustworthy boundaries, masks unclosed values through end/newline fail-safe, and added exact regressions for premature double/single quotes, apostrophes, escaped JSON quotes/backslashes, Authorization values, delimiter preservation, and ordinary maintenance text.
- Found that provider-name-only Ollama trust also covered remote/private Ollama deployments. Replaced it with actual base-URL loopback verification and added chat/embedding regressions.
- Found that a structurally valid exported policy could be cloned and relabeled as local. Replaced structural trust with frozen module-issued objects registered in a private `WeakSet` and added forged/mutated regressions.
- Found Unicode compatibility characters and zero-width format characters could evade ASCII-oriented secret patterns. Added NFKC/Cf normalization before matching.
- Found JavaScript code-unit slicing could split a surrogate pair. Switched the cap to code-point-safe slicing.
- Found custom embedding models inherited the global provider's local policy despite having unknown transport. They now default to external masking and require an opaque policy for any loopback exception.
- Found the dormant direct Ollama client bypassed the boundary and reflected caught errors into logs. Routed both requests through the boundary and made failure logging content-free.
- Found that rethrowing an `AIProviderError` marked `RATE_LIMITED` could preserve a malicious message. Reconstructed it with the same code/provider and a constant safe message.
- Found that a regex-based control-character normalizer violated the repository lint rule. Replaced it with explicit code-point normalization without weakening behavior.
- Found two test-only mock typing errors during typecheck. Reworked the assertions to inspect strongly typed `vi.fn` handles.
- Rechecked the complete diff for raw prompt/query/content logger fields, unchanged tenant/facility filters, model-call coverage, secret patterns, and whitespace errors. No unresolved P0/P1/P2 finding remains in this task branch.

## Residual risks

- Masking is intentionally high-confidence. Unlabeled digit-only phone numbers, personal names, street addresses, and unknown vendor-specific token formats are not broadly masked because doing so would corrupt legitimate technical manuals and asset identifiers. Adding a new provider/token format requires a focused pattern and regression corpus.
- Stable placeholders intentionally permit equality correlation for the lifetime of one backend process. They are different after process restart and cannot be reversed without the ephemeral process key.
- External-provider retention/deletion behavior remains controlled by each provider's contract and configuration; this change minimizes payloads but cannot enforce vendor-side retention.
- Loopback trust is based on the configured URL's parsed hostname. Deployment controls must still prevent a trusted local endpoint/proxy from forwarding raw prompts off-host.
- Existing provider configuration accepts Ollama as the intended Anthropic embedding fallback when no OpenAI key exists, but `aiProviderService.createEmbeddingModel` currently throws instead of constructing that fallback. The boundary already classifies the intended destination fail-closed using the real base URL; restoring the factory behavior belongs in the provider/limiter integration because that file is outside this task's ownership and overlaps the limiter branch.
- `ollamaService.ts` remains dormant and independently rate-limited. During limiter integration, preserve its boundary preparation and content-free logs while replacing its local semaphore with the reviewed shared limiter.

## Forbidden-action confirmation

No production command, deployment, push, database/schema/migration change, provider-state mutation, secret read/print, destructive external action, `tenantResolver` edit, infrastructure edit, or modification to `/Users/kaantufan/Desktop/neryth` occurred. All implementation and verification work stayed in `/private/tmp/neryth-remaining-privacy`.
