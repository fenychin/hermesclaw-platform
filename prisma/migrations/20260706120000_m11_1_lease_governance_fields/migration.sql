-- m11_1_lease_governance_fields (M11.1: API contract convergence - finding #3)
--
-- Background:
--   The API contract audit identified that /api/connectors/[id]/leases
--   is missing three governance fields (traceId / approvalSnapshotId /
--   policySnapshotVersion). These fields are required for end-to-end
--   traceability across ConnectorLease, AuditLog, and ApprovalCheckpoint.
--
--   This migration:
--     1. Adds the three governance columns to ConnectorLease (nullable
--        to preserve backward compatibility with existing rows).
--     2. Adds a top-level traceId column to AuditLog so that governance
--        queries can locate audit entries by trace without falling back
--        to contextSnapshot->>'traceId' JSON extraction (which would not
--        be covered by the @@index for performance).
--     3. Creates single-column indexes on ConnectorLease.traceId and
--        .approvalSnapshotId, plus a composite index on
--        AuditLog(workspaceId, traceId) to support the multi-tenant
--        audit chain query pattern.
--
--   Per M10 fix rationale: this migration is ASCII-only and matches the
--   existing _underscore_naming convention used throughout the chain.

-- ============================================================
-- Section 1: ConnectorLease governance columns
-- ============================================================

-- AlterTable
ALTER TABLE "ConnectorLease" ADD COLUMN "traceId" TEXT;
ALTER TABLE "ConnectorLease" ADD COLUMN "approvalSnapshotId" TEXT;
ALTER TABLE "ConnectorLease" ADD COLUMN "policySnapshotVersion" TEXT;

-- CreateIndex
CREATE INDEX "ConnectorLease_traceId_idx" ON "ConnectorLease"("traceId");

-- CreateIndex
CREATE INDEX "ConnectorLease_approvalSnapshotId_idx" ON "ConnectorLease"("approvalSnapshotId");

-- ============================================================
-- Section 2: AuditLog.traceId top-level column + composite index
-- ============================================================

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "traceId" TEXT;

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_traceId_idx" ON "AuditLog"("workspaceId", "traceId");