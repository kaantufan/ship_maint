# Current project state

Review date: **2026-10-23**, Asia/Famagusta. Scope: local metadata, resident manifests, imported dated evidence. No production connection or new product test run was made.

## Main checkout

- Canonical directory: `/Users/kaantufan/Desktop/Projects/Neryth/00-source/neryth-main`.
- Compatibility path: `/Users/kaantufan/Desktop/neryth` is a symlink to that directory.
- Observed branch: `codex/wip-workspace-recovery-20260823`.
- Observed HEAD: `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`.
- Existing index and staged changes were snapshotted before documentation edits. They must remain untouched.
- Broad `git status` content inspection blocked on cloud-backed files and was stopped. Read-only index/staged metadata commands completed.
- Root manifest: `neryth`, `1.0.0-v7.2`, Node `>=22.13.0`. This version string does not summarize all later local work.

Initial bounded metadata discovery observed 65,779 entries, including 56,752 `dataless` entries. This discovery included nested workspace metadata and is **not** the documentation catalog's scope or a complete disk inventory. Dependencies, Git object stores, protected backups, and several generated directories were excluded. No recursive content scan or bulk hydration was performed.

## Separate native candidate

The resident candidate is `/Users/kaantufan/.codex/workspaces/neryth-native-signature-20261003`, branch `codex/native-signature-remediation-20261003`, HEAD `2018e58c93a7919e5147c40bc1abaa1bc5643ca4`.

Its Git directory points into the separate `neryth-remediation-20260930/source` Git family. Tracked status was clean during read-only inspection; untracked and ignored files were not audited. Do not move it into this checkout or substitute its results for main.

| Observation on October 23 | Main recovery checkout | Separate native candidate |
|---|---|---|
| React / router / test manifest | React 18 / router 6 / Vitest 3 | React 18 / router 7 / Vitest 4 |
| Migration directories | 45 plus lock | 75 plus lock |
| Schema models | Content unavailable; not recounted | 110 models, 69 enums |
| Locale files | 11 files; content unavailable | 11 locales, 3,068 leaf keys each, equal key sets |
| Arabic picker | Not verified | Registered in candidate source |
| Mobile | Older `App.tsx` prototype | Expo 57 / React Native 0.86.3 native architecture |
| CI YAML | Cloud content not inspected | 9 jobs defined; definition is not an execution result |

Locale counts use arrays as single leaves; counting key sets does not replace strict parity checks.

## Other observed local checkouts

| Location under `~/.codex/workspaces/` | Branch / HEAD |
|---|---|
| `neryth-remediation-20260930/source` | `codex/mobile-remediation-approved-20260930` / `d43e5e61197f354fd0732e762e90b922560b1e10` |
| `neryth-coverage-governance-20261004` | `codex/coverage-governance-adoption-20261004` / `5494d5c448f6b8e84c7b2c1db7abc039b11f4f9f` |
| `neryth-ci-shared-prerequisite-20261004` | `codex/ci-shared-prerequisite-20261004` / `f93cad1598352669ec3ac4ca12c3f685014edaba` |
| `neryth-remediation-20260930/ux-followup` | Detached / `d43e5e61197f354fd0732e762e90b922560b1e10` |

The main Git family's registry also has 19 linked-worktree entries. Their pointer contents are cloud-backed; active ownership, target paths, and removability were not established. Registry age is not deletion approval.

## Release and security boundary

The imported October 4 candidate snapshot is `NO_GO_OPEN_GATES`: 53 HIGH aggregate dependency records, 47 HIGH production dependency records, failing mobile audit, CI Build/Docker skipped. Local tests/rehearsals in that packet retain their narrower PASS scope. The observed historical production SHA was `b1cccd6486baff51f65cc6fc82576ce939625cc6`; this is **not** a live October 23 observation.

The OpenChamber report is dated October 9–10 and records a truncated deployed SHA only. Its 19 assertions remain untriaged. A session update on October 14 is not a later report or a new test date. See [security evidence](../security/README.md).

Open release gates include fresh audit, exact-source CI, authenticated authorization coverage, fresh predeploy/offsite recovery evidence, storage cutover/migrations, native/device/provider, and signing/store acceptance. This task does not close them.

## Known source/documentation issues

1. Main `install:all` references absent `promotional-site`; use explicit main package installs after preparing resident source. No runtime script was changed here.
2. Main README and START_HERE could not be downloaded by the targeted attempts; their original cloud placeholders were preserved by identity in the dated archive before new resident entry points were written.
3. Old model/key counts and the “single baseline migration” claim were removed from current guidance. They were not replaced with the candidate's counts for main.
4. Earlier program-management indexes and reports are discovery/history inputs, not an alternate current operating contract.
5. The exact seven-object cleanup was explicitly approved and completed (7 deleted / 0 skipped / 0 errors). The [single-use execution receipt](../catalog/cleanup-execution.json) binds it to the immutable proposal. See [the refresh report](../reports/2026-10-23-repository-refresh.md) for actual actions and validation. Further cleanup requires a new manifest and approval.
