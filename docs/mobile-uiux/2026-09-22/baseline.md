# Baseline and preservation

Read-only verification on 2026-09-22:

| Checkout | Branch | HEAD | State |
|---|---|---|---|
| Main | codex/wip-workspace-recovery-20260823 | a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054 | 31 staged, no unstaged, untracked 22-09UI/ |
| Protected native | codex/mobile-redesign-release-20260905 | ef0b2b5a4fbbf19f3a3ded49337e2e0b1b49de29 | Clean |
| Candidate | codex/mobile-uiux-20260922 | ef0b2b5a4fbbf19f3a3ded49337e2e0b1b49de29 | Newly created linked worktree |

Root AGENTS.md read in both repositories; no other AGENTS.md found beneath the project hub or in checked ancestors. Main worktree enumeration timed out; do not repair it as part of this task. Main `mobile/` is not an implementation target.

## Protected staged inventory
`.superpowers/sdd/progress.md`; `05-09DURUMRAPOR.md`; `08-09DURUMRAPOR.md`; three telemetry plans in `docs/plans/`; `docs/program-management/2026-08-19-current-state-summary.md`, `2026-08-19-remaining-work-plan.md`, `README.md`; inventory `CLASSIFICATION_RULES.md`, `WORKTREE_REGISTRY.md`; plans README and five category INDEX.md files; reports README and seven category INDEX.md files; `docs/reports/neryth-prod-12aug/{baseline-files.sha256,mobile-baseline-files.sha256,phase-00-baseline.md}`; `docs/superpowers/plans/{2026-07-28-live-critical-workflow-remediation.md,2026-08-12-neryth-prod-12aug.md,2026-08-19-plan-report-documentation-organization.md}`. No content edits or staging in this checkout.

## Historical evidence is not candidate evidence
Native report `docs/reports/mobile-release/native-development-e2e.md` and recovery closure matrix report Android UI 10/10 but final database verification failure; iOS 3/10 and reauthentication failure. Later interrupted/mismatched-runtime runs do not provide a development PASS. Existing screenshots are synthetic React Native Web, not native screenshots.

## Initial native execution boundary (subsequently superseded by explicit permission)
`scripts/mobile-e2e/run-local.sh` performs migration deployment, fixture creation/cleanup, generated native-tree cleanup and simulator provisioning; existing flows clear app state. These actions are not silently authorized by this UI task. No canonical native harness run initiated. Source work continues independently. Native rendering, physical accessibility, performance, DB receipts and release remain unproven.

The user subsequently explicitly approved only canonical run-owned test DB migrations, synthetic fixtures and owner-verified cleanup;12 runs are now closed (native-runs.md). Production, existing simulator data and unrelated resources remain protected.

## Preservation readback limit
The protected recovery checkout was reread clean at `ef0b2b5a4fbbf19f3a3ded49337e2e0b1b49de29`. A late read-only `git status` in main failed with a too-short packfile error and timed out. No repair, reset, hydration or cleanup was attempted. Main's final complete status cannot be re-attested from that failed command; the initial31-staged inventory remains the confirmed baseline. This task issued no edit/stage/commit command in main.
