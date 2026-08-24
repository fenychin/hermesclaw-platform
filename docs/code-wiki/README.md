# HermesClaw-v3 - Code Wiki

Version: 3.44.04-dev. Last updated 2026-07-23.

Governance: see [AGENTS.md](../../AGENTS.md) and [CLAUDE.md](../../CLAUDE.md).

This wiki is a code-level tour of the HermesClaw-v3 repository, split by module into separate Markdown files for easy navigation and diff review. Every section references real file paths so you can jump from doc to code.

## Reading Path

```
0. Intro and overview
   - 00-overview.md            Project definition + tech stack + doc index
   - 01-architecture.md        Three-domain principle + context loop + key data flows

1. Physical layout
   - 02-monorepo.md            pnpm workspace + apps + packages dependency graph
   - 03-database.md            Prisma schema model list (100+ tables)

2. Module deep dives
   - 04-apps-web.md            Next.js app routes + lib/server services
   - 05-hermes-kernel.md       Hermes control kernel (handlers + policy + harness)
   - 06-openclaw-adapter.md    OpenClaw execution runtime (executor + channels + gateway)
   - 07-runtime-pool.md        Hermes Runtime Pool (M2 MVP to M12 Phase 2)
   - 08-industry-pack-sdk.md   Industry Pack SDK + server-side loader
   - 09-event-contracts.md     Cross-domain Zod contracts and event payloads

3. Governance and runtime
   - 10-harness-eval.md        Harness evaluation engine (orchestrator + signals)
   - 11-workflow-engine.md     Workflow Runtime Engine + Multi-Agent Orchestrator
   - 12-approval-canary-rollback.md  Approval to Canary to Rollback loop
   - 13-capability-registry.md        Capability Registry and health
   - 14-connectors.md          Connectors (email / github / http / openclaw)
   - 15-audit.md               AuditLog + writeAuditLog + two-phase audit

4. Assets and ops
   - 16-industry-packs.md      Industry pack assets
   - 17-runtime.md             Local dev / debug / deploy / troubleshoot
   - 18-glossary.md            Key terms (L1-L4, Workspace, Harness, etc.)
```

## Core Constraints (from AGENTS.md meta-rules)

| Constraint | Source | Definition |
|------------|--------|------------|
| Three-domain principle | AGENTS.md sec 1.2 | Hermes, OpenClaw, and Industry Pack cannot cross boundaries |
| Runtime contracts | AGENTS.md sec 3.1-3.5 | Cross-domain traffic must use standard Zod contract objects |
| Idempotency | AGENTS.md sec 3.4 | Every write action needs `idempotencyKey` and returns `receipt` |
| High-risk gate | AGENTS.md sec 5.2 | L1-L4 automation x low/medium/high/critical risk matrix |
| Governance canary | AGENTS.md sec 4.3-4.5 | Proposal to Approval to Canary (24h) to Promote / Rollback |
| Audit trail | AGENTS.md sec 6.2 | 14 P0 governance actions must land in AuditLog with workspaceId as top-level |
| Runtime Pool | AGENTS.md sec 3.6 | Forbidden to spawn long-lived Hermes child processes inside main web process |

## Project One-liner

HermesClaw-v3 is an AI digital employee OS for SMEs. It is composed of:

- Hermes Control Kernel: intent understanding, planning, memory, orchestration, policy, governance, evolution.
- OpenClaw Execution Runtime: multi-channel sessions, connector actions, device collaboration, on-site data capture, event ingestion.
- Industry Pack Layer: industry templates, role skills, knowledge packs, workflow templates, KPI models, connector mappings.

The first deployed industry pack is foreign-trade (v1.2.0); the second is industry-intelligence-v2 (v2.0.0).

## Key Repository Locations

| Asset | Path | Scale |
|-------|------|-------|
| Meta rules | [AGENTS.md](../../AGENTS.md) | ~74KB |
| Engineering | [CLAUDE.md](../../CLAUDE.md) | ~70KB |
| Next.js Web | [apps/web/src/app](../../apps/web/src/app/) | 80+ routes |
| Server Library | [apps/web/src/lib/server](../../apps/web/src/lib/server/) | 90+ services |
| Hermes Kernel | [packages/agent-os/src/kernel](../../packages/agent-os/src/kernel/) | 12 handlers |
| OpenClaw Adapter | [packages/agent-os/src/adapter](../../packages/agent-os/src/adapter/) | 4 engines |
| Runtime Pool | [packages/agent-os/src/runtime-pool](../../packages/agent-os/src/runtime-pool/) | M2 MVP |
| Contracts | [packages/agent-os/src/event-contracts](../../packages/agent-os/src/event-contracts/) | 33 Zod files |
| Database | [prisma/schema.prisma](../../prisma/schema.prisma) | 100+ models |
| Industry Packs | [industry-packs/](../../industry-packs/) | 2 packs |

## Generation Info

- Generated from current repo state via Codex conversational Explore plus filesystem scan.
- Date: 2026-07-23.
