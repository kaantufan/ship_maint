# Neryth — provider adapter

Reviewed: 2026-10-23. The provider-independent operational contract is [AGENTS.md](AGENTS.md).

Read, in order:

1. [AGENTS](AGENTS.md).
2. [Current state](docs/current/PROJECT_STATE.md).
3. [Repository memory](MEMORY.md).
4. [Security index](docs/security/README.md).
5. The task's current source and applicable nested instructions.

The previous V7.2 narrative, command registry, and historical architecture are preserved [verbatim in the archive](docs/archive/2026-10-23-entrypoints/CLAUDE.original.md). Historical statements such as “all audit findings closed” are not current release approval.

Existing `.claude/agents/`, `.claude/commands/`, `.codex/agents/`, and `.agents/skills/` remain in place. Their presence does not prove that a scheduled task is running or that a historical phase should be replayed. Review a role or skill's current instructions before using it.

Speak Turkish with the owner. Keep code, comments, and commits in English. Preserve dirty work, security failures, evidence, and cloud placeholders. Use [the handoff](docs/current/HANDOFF.md) for the current task state rather than reconstructing it from provider-specific chat history.
