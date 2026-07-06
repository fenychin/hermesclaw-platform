-- m10_schema_alignment_fix (M10 Task 0: column-level schema alignment)
--
-- Background:
--   After M9 (m9_complete_runtime_pool_tables) the migration chain can
--   complete on a fresh DB with zero errors and builds 80/80 tables.
--   However, prisma migrate diff still reports column-level drifts
--   between schema.prisma and the freshly-migrated DB.  These drifts do
--   NOT block runtime reads/writes (Prisma client is permissive about
--   Float vs DoublePrecision; index differences are performance-only),
--   but they ARE part of "actual output structure vs expected" that
--   must align per M10 Task 0 hard constraint.
--
--   Drifts discovered (all enumerated below):
--     1.  9 columns: Float -> DoublePrecision (precision alignment)
--     2.  9 columns: SET DEFAULT '...'::jsonb (dbgenerated form, to match
--                    schema.prisma @default(dbgenerated(...)) markers)
--     3.  4 columns: DROP DEFAULT (updatedAt x3, workspaceId default)
--     4.  2 columns: DROP NOT NULL (WorkflowRun.startedAt / WorkspaceMember.id)
--     5.  1 column:  DROP DEFAULT on startedAt
--     6.  2 columns: column-level type swap to enum
--                    (Skill.source text -> "SkillSource",
--                     HarnessProposal.status text -> "HarnessProposalStatus")
--     7.  1 column:  DROP COLUMN canaryConfig (legacy field)
--     8.  3 indexes: DROP (WorkflowRun indexes no longer match schema)
--     9.  3 indexes: CREATE (HarnessProposal.status_idx, composite index,
--                    Skill.source_idx)
--
--   IMPORTANT: All jsonb defaults below use the '...': :jsonb literal
--   cast form (not plain '{}' or '[]').  This is required because
--   schema.prisma marks these columns with @default(dbgenerated("'{}'"))
--   rather than @default("{}"); prisma migrate diff distinguishes the two
--   forms and only the dbgenerated form reconciles to zero diff.
--
--   Data safety verified on hermesclaw_m10_task0_v1:
--     * Skill table: 0 rows (empty, source conversion safe)
--     * HarnessProposal table: 0 rows + canaryConfig all NULL
--       (column drop safe, status conversion safe)
--
--   This migration is ASCII-only (Prisma 7 SQL parser byte offset
--   sensitivity, same rationale as M9 fix).

-- ============================================================
-- Section 1: Float -> DoublePrecision (9 columns)
-- ============================================================

-- AlterTable
ALTER TABLE "AgentMemoryEntry" ALTER COLUMN "confidence" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "CapabilityVersion" ALTER COLUMN "avgLatencyMs" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "CreditLedger" ALTER COLUMN "amount" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "EvolutionLog" ALTER COLUMN "errorRate" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "successRate" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "analysisDurationSeconds" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "ExchangeRate" ALTER COLUMN "value" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "change24h" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Invoice" ALTER COLUMN "amount" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "MarketIntelligence" ALTER COLUMN "credibility" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Memory" ALTER COLUMN "confidence" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "MemoryRevision" ALTER COLUMN "confidence" SET DATA TYPE DOUBLE PRECISION;

-- ============================================================
-- Section 2: Default value additions (dbgenerated form, 9 columns)
-- ============================================================

-- AlterTable
ALTER TABLE "HarnessProposal" ALTER COLUMN "evidence" SET DEFAULT '[]'::jsonb,
ALTER COLUMN "affectedAgents" SET DEFAULT '[]'::jsonb;

-- AlterTable
ALTER TABLE "HermesCognitiveSession" ALTER COLUMN "inputContext" SET DEFAULT '{}'::jsonb;

-- AlterTable
ALTER TABLE "OrchestrationSession" ALTER COLUMN "inputContext" SET DEFAULT '{}'::jsonb;

-- AlterTable
ALTER TABLE "RuntimeBinding" ALTER COLUMN "routingPolicy" SET DEFAULT '{}'::jsonb;

-- AlterTable
ALTER TABLE "StepRun" ALTER COLUMN "inputData" SET DEFAULT '{}'::jsonb;

-- AlterTable
ALTER TABLE "SubAgentTask" ALTER COLUMN "inputData" SET DEFAULT '{}'::jsonb;

-- AlterTable
ALTER TABLE "WorkflowRun" ALTER COLUMN "inputContext" SET DEFAULT '{}'::jsonb;

-- AlterTable
ALTER TABLE "search_task" ALTER COLUMN "targetJson" SET DEFAULT '{}'::jsonb,
ALTER COLUMN "planJson" SET DEFAULT '{}'::jsonb;

-- ============================================================
-- Section 3: Default value removals (4 columns)
-- ============================================================

-- AlterTable
ALTER TABLE "OpenClawDeliverySession" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "WorkflowSession" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "HermesCognitiveSession" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "WorkflowRun" ALTER COLUMN "workspaceId" DROP DEFAULT;

-- ============================================================
-- Section 4: Nullability + default on startedAt, WorkspaceMember.id
-- ============================================================

-- AlterTable
ALTER TABLE "WorkflowRun" ALTER COLUMN "startedAt" DROP NOT NULL,
ALTER COLUMN "startedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "WorkspaceMember" ALTER COLUMN "id" DROP DEFAULT;

-- ============================================================
-- Section 5: Column-level enum conversions (2 columns)
-- ============================================================

-- Skill.source: text -> "SkillSource" enum (data verified empty on v1)
-- AlterTable
ALTER TABLE "Skill" DROP COLUMN "source",
ADD COLUMN     "source" "SkillSource" NOT NULL DEFAULT 'CUSTOM';

-- HarnessProposal: drop legacy canaryConfig, retype status to enum
-- (data verified empty on v1; canaryConfig all NULL)
-- AlterTable
ALTER TABLE "HarnessProposal" DROP COLUMN "canaryConfig",
DROP COLUMN "status",
ADD COLUMN     "status" "HarnessProposalStatus" NOT NULL DEFAULT 'pending';

-- ============================================================
-- Section 6: Index alignment (3 DROP + 3 CREATE)
-- ============================================================

-- DropIndex
DROP INDEX "WorkflowRun_status_idx";

-- DropIndex
DROP INDEX "WorkflowRun_workflowId_idx";

-- DropIndex
DROP INDEX "WorkflowRun_workspaceId_idx";

-- CreateIndex
CREATE INDEX "HarnessProposal_status_idx" ON "HarnessProposal"("status");

-- CreateIndex
CREATE INDEX "HarnessProposal_workspaceId_status_createdAt_idx" ON "HarnessProposal"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Skill_source_idx" ON "Skill"("source");