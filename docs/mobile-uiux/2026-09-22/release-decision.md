# Release decision: NO-GO

Native-tested application checkpoint: `e85e6ad0b6688a5b55325abef0e3c0eab073451b`. The later diagnostic probe `b9c65f32eb20ea99383b69244d74aceefdc077a4` confirms the synthetic JSON-number write drift but does not fix production persistence. This is a local candidate, not a deployment or store submission.

1. Source validation is positive with documented integration skips. It does not override the final native DB failure.
2. Confirmed blocker: stored completion-operation JSONB does not match its immutable canonical payload hash. Full comparison remains enforced; no fix to production persistence or data model was guessed.
3. Android tablet UI10/10 is real emulator evidence only. Android phone interruption and iOS input/setup/toolchain gates remain incomplete. No physical-camera, VoiceOver/TalkBack, release profiler or production provider proof.
4. T01/T11 participant study and two-week maritime pilot did not occur. T02/T05–T09 presentation scope is partial; bounded shape/fade is not the full geometric-morph design.
5. No signed-device upgrade or rollback rehearsal, store/legal release evidence or assigned human rollout/stop owners. No rollout is authorized.

Safe continuation: follow progress.md and payload-hash-investigation.md in the candidate checkout; use only the approved isolated harness authority. Preserve dirty main, recovery source, all worktrees, unrelated containers and evidence. Any presentation rollback must keep the safe runtime and pending-data schema, and be device-tested before use; never erase pending work to recover.
