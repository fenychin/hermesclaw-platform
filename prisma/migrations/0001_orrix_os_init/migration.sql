-- ORRIX OS 底座迁移基线 0001_orrix_os_init（B4）
-- 由 prisma migrate diff --from-empty --to-schema prisma/schema.prisma 生成
-- 覆盖底座 148 model（142 + SPEC §4.3 六个可靠性模型）与全部枚举/索引/外键；
-- 不继承 HermesClaw 的 102 条行业迁移历史（行业表由行业包独立 schema 提供）。

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "WorkspaceKind" AS ENUM ('STANDARD', 'TESTER');

-- CreateEnum
CREATE TYPE "SkillSource" AS ENUM ('BUILTIN', 'CUSTOM', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "HarnessProposalStatus" AS ENUM ('draft', 'pending', 'approved', 'canary', 'active', 'deprecated', 'rejected', 'rolled_back');

-- CreateEnum
CREATE TYPE "RuntimeExecutionStatus" AS ENUM ('pending', 'approved', 'rejected', 'expired', 'executing', 'executed', 'failed');

-- CreateEnum
CREATE TYPE "RuntimeCompensationStatus" AS ENUM ('not_needed', 'in_progress', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "LearnedSkillDraftStatus" AS ENUM ('pending_review', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "LearnedSkillDraftProposedBy" AS ENUM ('user', 'agent', 'system');

-- CreateEnum
CREATE TYPE "PluginPromotionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PackKeyStatus" AS ENUM ('active', 'retired', 'compromised');

-- CreateEnum
CREATE TYPE "ProviderHealth" AS ENUM ('healthy', 'degraded', 'unknown', 'down');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'sent', 'failed', 'dead');

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'free',
    "automationLevel" TEXT NOT NULL DEFAULT 'L2',
    "automationL3ConfirmTokenHash" TEXT,
    "automationL4ConfirmTokenHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "kind" "WorkspaceKind" NOT NULL DEFAULT 'STANDARD',
    "memoryPolicy" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceSettings" (
    "workspaceId" TEXT NOT NULL,
    "defaultModel" TEXT NOT NULL DEFAULT 'deepseek-flash',
    "taskProviderMap" TEXT NOT NULL DEFAULT '{}',
    "workflowEngine" TEXT NOT NULL DEFAULT 'local',
    "webhookUrl" TEXT,
    "evalWindowHours" INTEGER NOT NULL DEFAULT 24,
    "notificationChannels" TEXT,
    "notificationPendingChannels" TEXT,
    "externalSearchProvider" BOOLEAN NOT NULL DEFAULT true,
    "externalSearchClassificationCeiling" TEXT NOT NULL DEFAULT 'PUBLIC',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceSettings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "WorkspaceMember" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "emailVerified" TIMESTAMP(3),
    "password" TEXT,
    "image" TEXT,
    "role" TEXT NOT NULL DEFAULT 'member',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "wechatUnionId" TEXT,
    "wechatOpenId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "source" TEXT NOT NULL DEFAULT 'custom',
    "category" TEXT NOT NULL,
    "bindSkills" TEXT NOT NULL,
    "bindConnectors" TEXT NOT NULL,
    "memoryPermission" TEXT NOT NULL DEFAULT 'read',
    "harnessVersion" TEXT NOT NULL DEFAULT 'v1.0.0',
    "automationLevel" TEXT NOT NULL DEFAULT 'L2',
    "canDo" TEXT NOT NULL,
    "cannotDo" TEXT NOT NULL,
    "statsJson" TEXT NOT NULL,
    "lastActive" TEXT,
    "industryId" TEXT,
    "templateId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "parentAgentId" TEXT,
    "harnessStatus" TEXT,
    "riskLevel" TEXT,
    "activeCanaryId" TEXT,
    "latestProposalId" TEXT,
    "latestProposalStatus" TEXT,
    "policySnapshotVersion" TEXT,
    "auditTraceId" TEXT,
    "leaseStatus" TEXT,
    "runtimeHealth" TEXT,
    "externalPluginHooks" TEXT,
    "harnessConfigJson" TEXT,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'agent',
    "taskName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "duration" TEXT NOT NULL,
    "detail" TEXT,
    "riskLevel" TEXT,
    "workflowRunId" TEXT,
    "traceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "AgentLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReasoningTrace" (
    "id" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "steps" JSONB NOT NULL,
    "totalDurationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReasoningTrace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "owner" TEXT NOT NULL,
    "relatedClient" TEXT,
    "country" TEXT,
    "productLine" TEXT,
    "activeAgents" TEXT NOT NULL,
    "riskPoints" TEXT NOT NULL,
    "nextActions" TEXT NOT NULL,
    "tags" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FileRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'archive',
    "size" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "parseStatus" TEXT NOT NULL DEFAULT 'unparsed',
    "vectorIndexStatus" TEXT NOT NULL DEFAULT 'unindexed',
    "parseSummary" TEXT,
    "parseContent" TEXT,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "relatedProjectId" TEXT,
    "versions" TEXT NOT NULL DEFAULT '[]',
    "operatedBy" TEXT NOT NULL DEFAULT '',
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FileRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectInstruction" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectInstruction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectSkillBinding" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalStatus" TEXT NOT NULL DEFAULT 'approved',
    "approvalCheckpointId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ProjectSkillBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectPriorityLink" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "connectorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ProjectPriorityLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectMember" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "memberType" TEXT NOT NULL DEFAULT 'USER',
    "userId" TEXT,
    "agentId" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "addedBy" TEXT NOT NULL DEFAULT 'system',
    "discussionStats" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectDiscussionSession" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "roundCount" INTEGER NOT NULL DEFAULT 0,
    "maxRounds" INTEGER NOT NULL DEFAULT 6,
    "participantAgentIds" TEXT NOT NULL,
    "conversationId" TEXT,
    "tokenBudgetUsed" INTEGER NOT NULL DEFAULT 0,
    "conclusionSummary" TEXT,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "concludedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "currentSpeakerAgentId" TEXT,
    "participantModels" TEXT,
    "currentThinking" TEXT,
    "devilAdvocateAgentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectDiscussionSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatSwarmRun" (
    "id" TEXT NOT NULL,
    "swarmId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT,
    "topic" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "phase" TEXT NOT NULL DEFAULT 'queen',
    "agentIds" TEXT NOT NULL,
    "participantModels" TEXT,
    "queenBrief" TEXT,
    "currentThinking" TEXT,
    "agentOutputs" TEXT,
    "agentScores" TEXT,
    "report" TEXT,
    "votes" TEXT,
    "tokenBudgetUsed" INTEGER NOT NULL DEFAULT 0,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "concludedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatSwarmRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Memory" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "relatedProject" TEXT,
    "relatedAgent" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'active',
    "projectId" TEXT,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Memory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryRevision" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "memoryId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "editedBy" TEXT NOT NULL,
    "reason" TEXT,
    "proposalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryAccessLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "memoryId" TEXT,
    "query" TEXT NOT NULL,
    "hit" BOOLEAN NOT NULL,
    "recalledCount" INTEGER NOT NULL DEFAULT 0,
    "sourceTaskId" TEXT,
    "sourceStep" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeGap" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "affectedWorkflows" TEXT,
    "suggestedSource" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "filledByTaskId" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeGap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Connector" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "iconEmoji" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'available',
    "category" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'custom',
    "version" TEXT,
    "health" TEXT,
    "lastSync" TEXT,
    "permissions" TEXT NOT NULL,
    "usedByAgents" TEXT NOT NULL,
    "config" JSONB,
    "rateLimit" INTEGER NOT NULL DEFAULT 100,
    "rateLimitUsed" INTEGER NOT NULL DEFAULT 0,
    "rateLimitResetAt" TIMESTAMP(3),
    "packId" TEXT,
    "requiredAutomationLevel" TEXT NOT NULL DEFAULT 'L1',
    "lastHeartbeatAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Connector_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT 'v1.0.0',
    "category" TEXT NOT NULL,
    "source" "SkillSource" NOT NULL DEFAULT 'CUSTOM',
    "status" TEXT NOT NULL DEFAULT 'active',
    "inputSchema" TEXT NOT NULL,
    "outputSchema" TEXT NOT NULL,
    "usedByAgents" TEXT NOT NULL,
    "scenarios" TEXT NOT NULL,
    "skillMdContent" TEXT,
    "zipPath" TEXT,
    "isValid" BOOLEAN NOT NULL DEFAULT true,
    "automationLevel" TEXT NOT NULL DEFAULT 'L2',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Skill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkillBinding" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "approvalStatus" TEXT NOT NULL DEFAULT 'approved',
    "approvalCheckpointId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "orderId" INTEGER NOT NULL DEFAULT 0,
    "automationLevel" TEXT NOT NULL DEFAULT 'L2',

    CONSTRAINT "SkillBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HarnessProposal" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL DEFAULT 'medium',
    "proposalType" TEXT NOT NULL DEFAULT 'eval_rule',
    "signalSnapshot" TEXT NOT NULL DEFAULT '',
    "workspaceId" TEXT NOT NULL,
    "triggeredBy" TEXT,
    "triggerReason" TEXT,
    "problemStatement" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "proposedChange" JSONB,
    "targetSkillId" TEXT,
    "requiresHumanApproval" BOOLEAN NOT NULL DEFAULT true,
    "estimatedImpact" TEXT NOT NULL,
    "affectedAgents" JSONB NOT NULL DEFAULT '[]',
    "rollbackPlan" TEXT,
    "status" "HarnessProposalStatus" NOT NULL DEFAULT 'pending',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedBy" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rolledBackBy" TEXT,
    "rolledBackAt" TIMESTAMP(3),
    "canaryStartedAt" TIMESTAMP(3),
    "canaryWindowHours" INTEGER NOT NULL DEFAULT 24,
    "canaryMetrics" JSONB,
    "activatedAt" TIMESTAMP(3),
    "canaryCompletedAt" TIMESTAMP(3),
    "canaryRollbackReason" TEXT,
    "previousSnapshot" JSONB,
    "agentId" TEXT,
    "triggerData" JSONB,
    "currentHarnessVersion" TEXT,
    "proposedChanges" JSONB,
    "reasoning" TEXT,
    "riskAssessment" TEXT,
    "approvalStatus" TEXT DEFAULT 'pending',
    "rejectionReason" TEXT,
    "newHarnessVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HarnessProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "title" TEXT NOT NULL,
    "projectId" TEXT,
    "agentAutoReply" TEXT NOT NULL DEFAULT 'mention',
    "humanTakeoverMode" TEXT NOT NULL DEFAULT 'none',
    "takeoverByUserId" TEXT,
    "takeoverAt" TIMESTAMP(3),
    "takeoverPendingReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationMessage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "senderUserId" TEXT,
    "senderAgentId" TEXT,
    "senderName" TEXT,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "traceId" TEXT,

    CONSTRAINT "ConversationMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "detail" TEXT,
    "riskLevel" TEXT,
    "contextSnapshot" JSONB,
    "automationLevel" TEXT,
    "triggeredBy" TEXT NOT NULL DEFAULT 'user',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "workflowRunId" TEXT,
    "traceId" TEXT,
    "inputHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerSnapshot" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "answerId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "answerViewModel" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "AnswerSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionProposal" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "answerId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "userIntentSummary" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "automationLevel" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "requiresHumanApproval" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT NOT NULL DEFAULT 'not_required',
    "approvalCheckpointId" TEXT,
    "steps" JSONB NOT NULL,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "workflowId" TEXT,
    "executionSummaryId" TEXT,
    "auditTraceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "policySnapshotVersion" TEXT NOT NULL,
    "blockedReason" TEXT,
    "failureReason" TEXT,
    "rollbackReason" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExecutionProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionProposalEvent" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventPayload" JSONB NOT NULL,
    "traceId" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionProposalEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionProposalEvidenceLink" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "evidenceKind" TEXT NOT NULL,
    "stepId" TEXT,
    "receiptId" TEXT,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionProposalEvidenceLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvolutionLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "triggeredBy" TEXT NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "triggered" BOOLEAN NOT NULL DEFAULT false,
    "errorRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "successRate" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "totalLogs" INTEGER NOT NULL DEFAULT 0,
    "provider" TEXT,
    "model" TEXT,
    "proposalId" TEXT,
    "reason" TEXT,
    "reportMd" TEXT,
    "reportId" TEXT,
    "logSample" TEXT,
    "analysisDurationSeconds" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvolutionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolRegistry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL DEFAULT 'low',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ToolRegistry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolGrant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "toolId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "issuedBy" TEXT NOT NULL,
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "approvedBy1" TEXT,
    "approvedBy2" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Workflow" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "nodes" TEXT NOT NULL,
    "edges" TEXT NOT NULL,
    "industryId" TEXT,
    "templateId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workflow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowRun" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "workflowVersion" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "mode" TEXT NOT NULL DEFAULT 'sequential',
    "triggeredBy" TEXT NOT NULL DEFAULT 'system',
    "triggerType" TEXT NOT NULL DEFAULT 'manual',
    "inputContext" JSONB NOT NULL DEFAULT '{}',
    "outputContext" JSONB,
    "envelopeSnapshot" JSONB,
    "stepLogs" JSONB NOT NULL DEFAULT '[]',
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "agentId" TEXT,
    "sessionId" TEXT,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastHeartbeatAt" TIMESTAMP(3),
    "trigger" TEXT NOT NULL DEFAULT 'manual',
    "input" TEXT NOT NULL DEFAULT '{}',
    "output" TEXT,
    "error" TEXT,
    "parentRunId" TEXT,
    "finishedAt" TIMESTAMP(3),
    "profileId" TEXT,
    "profileVersion" TEXT,
    "packId" TEXT,
    "packVersion" TEXT,

    CONSTRAINT "WorkflowRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowNodeRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "output" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "WorkflowNodeRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StepRun" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "inputData" JSONB NOT NULL DEFAULT '{}',
    "outputData" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "agentId" TEXT,
    "capabilityId" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastHeartbeatAt" TIMESTAMP(3),
    "parentStepId" TEXT,
    "childStepIds" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StepRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrchestrationSession" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "orchestratorAgentId" TEXT NOT NULL,
    "subAgentIds" TEXT NOT NULL DEFAULT '[]',
    "mode" TEXT NOT NULL DEFAULT 'sequential',
    "status" TEXT NOT NULL DEFAULT 'initializing',
    "goal" TEXT NOT NULL,
    "inputContext" JSONB NOT NULL DEFAULT '{}',
    "mergedOutput" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "humanInterventionReason" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrchestrationSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubAgentTask" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "instruction" TEXT NOT NULL,
    "inputData" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "output" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxRetries" INTEGER NOT NULL DEFAULT 2,
    "timeoutMs" INTEGER NOT NULL DEFAULT 60000,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubAgentTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentMessage" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "fromAgentId" TEXT NOT NULL,
    "toAgentId" TEXT NOT NULL,
    "fromRole" TEXT NOT NULL,
    "messageType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "correlationId" TEXT,
    "taskId" TEXT,
    "stepId" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "protocolVersion" TEXT NOT NULL DEFAULT '1.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "source" TEXT,
    "relatedType" TEXT,
    "relatedId" TEXT,
    "projectId" TEXT,
    "dueAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Report" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'MORNING',
    "title" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "content" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dataSnapshot" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalCheckpoint" (
    "id" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "proposalId" TEXT,
    "decision" TEXT NOT NULL DEFAULT 'pending',
    "triggerReason" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "automationLevel" TEXT NOT NULL,
    "actionSummary" TEXT NOT NULL,
    "inputSnapshot" JSONB NOT NULL,
    "policySnapshotVersion" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "requiredSigners" TEXT,
    "signedList" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "requestedBy" TEXT,
    "reviewComment" TEXT,
    "checklist" JSONB,

    CONSTRAINT "ApprovalCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryPlan" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "parentPlanId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "payload" JSONB NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "automationLevel" TEXT NOT NULL,
    "approvalCheckpointId" TEXT,
    "policySnapshotVersion" TEXT NOT NULL,
    "auditTraceId" TEXT,
    "createdBy" TEXT NOT NULL,
    "revisedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryRecord" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "taskId" TEXT,
    "planId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "parentRecordId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'partial',
    "summary" JSONB NOT NULL,
    "receiptIntegrity" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT,
    "traceId" TEXT,
    "rollbackStatus" TEXT,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evaluatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcceptanceCriterion" (
    "id" TEXT NOT NULL,
    "criterionId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "verificationMethod" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "evidenceRefs" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "failureReason" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcceptanceCriterion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RollbackRecord" (
    "id" TEXT NOT NULL,
    "rollbackId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "taskId" TEXT,
    "planId" TEXT,
    "deliveryRecordId" TEXT,
    "rollbackType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "rollbackPlan" TEXT,
    "reason" TEXT,
    "requestedBy" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkpointId" TEXT,
    "executedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "restoredArtifacts" JSONB,
    "traceId" TEXT,
    "auditTraceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RollbackRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimeApprovalExecution" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "executionStatus" "RuntimeExecutionStatus" NOT NULL DEFAULT 'pending',
    "executionResult" JSONB,
    "executionError" TEXT,
    "compensationStatus" "RuntimeCompensationStatus" NOT NULL DEFAULT 'not_needed',
    "compensationError" TEXT,
    "executedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RuntimeApprovalExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HarnessSnapshot" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "proposalId" TEXT,
    "snapshotType" TEXT NOT NULL DEFAULT 'pre-canary',
    "agentConfig" JSONB NOT NULL,
    "workflowTemplates" JSONB NOT NULL,
    "skillBindings" JSONB NOT NULL,
    "connectorBindings" JSONB NOT NULL,
    "memoryPolicy" JSONB,
    "policySnapshotVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "restoredAt" TIMESTAMP(3),
    "restoredBy" TEXT,
    "workflowRunId" TEXT,

    CONSTRAINT "HarnessSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HarnessCanary" (
    "id" TEXT NOT NULL,
    "canaryId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "trafficPercent" INTEGER NOT NULL DEFAULT 10,
    "observationWindowMs" INTEGER NOT NULL DEFAULT 86400000,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "promotedAt" TIMESTAMP(3),
    "promotedBy" TEXT,
    "rolledBackAt" TIMESTAMP(3),
    "rolledBackBy" TEXT,
    "rollbackReason" TEXT,
    "observationMetrics" JSONB,
    "workflowRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HarnessCanary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HarnessRollback" (
    "id" TEXT NOT NULL,
    "rollbackId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "canaryId" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "triggeredBy" TEXT NOT NULL DEFAULT 'system',
    "triggerType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "restoredFields" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "workflowRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HarnessRollback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActionReceipt" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "receiptHash" TEXT,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL,
    "response" JSONB,
    "errorCode" TEXT,
    "failureReason" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER,
    "compensationStrategy" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "workspaceId" TEXT NOT NULL,
    "traceId" TEXT,
    "compiledPrompt" TEXT,
    "modelParams" JSONB,
    "inputVersionSnapshot" JSONB,
    "outputAssetIds" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActionReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionSummary" (
    "id" TEXT NOT NULL,
    "summaryId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "finalStatus" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL,
    "eventCount" INTEGER NOT NULL,
    "receiptHashes" TEXT NOT NULL DEFAULT '[]',
    "error" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionSummary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvaluationReport" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL,
    "issues" JSONB NOT NULL DEFAULT '[]',
    "summaryMd" TEXT,
    "analysis" JSONB NOT NULL DEFAULT '{}',
    "evidencePackId" TEXT,
    "profileId" TEXT,
    "profileVersion" TEXT,
    "packId" TEXT,
    "packVersion" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvaluationReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionEvent" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "workspaceId" TEXT NOT NULL,
    "connectorId" TEXT,
    "deviceId" TEXT,
    "receiptHash" TEXT,
    "parentWorkflowRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskEnvelope" (
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "industryId" TEXT,
    "agentId" TEXT,
    "actionType" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "automationLevel" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "callbackTarget" TEXT,
    "policySnapshotVersion" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0',
    "traceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskEnvelope_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "Artifact" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'document',
    "sourceType" TEXT NOT NULL DEFAULT 'artifact',
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "receiptHash" TEXT,
    "connectorId" TEXT,
    "parseStatus" TEXT NOT NULL DEFAULT 'pending',
    "parseSummary" TEXT,
    "operatedBy" TEXT NOT NULL,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Artifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtifactRecord" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "connectorId" TEXT,
    "receiptId" TEXT NOT NULL,
    "receiptHash" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageRef" TEXT NOT NULL,
    "previewKind" TEXT NOT NULL DEFAULT 'none',
    "retentionUntil" TIMESTAMP(3),
    "sensitivity" TEXT NOT NULL DEFAULT 'internal',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "failureReasonCode" TEXT,
    "failureMessage" TEXT,
    "automationLevel" TEXT NOT NULL DEFAULT 'L2',
    "riskLevel" TEXT NOT NULL DEFAULT 'low',
    "approvalStatus" TEXT NOT NULL DEFAULT 'not_required',
    "auditTraceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArtifactRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtifactAccessGrant" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "auditTraceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactAccessGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtifactIntegrityCheck" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "expectedSha256" TEXT NOT NULL,
    "actualSha256" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkReason" TEXT NOT NULL DEFAULT 'initial',
    "auditTraceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactIntegrityCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectorLease" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "taskId" TEXT,
    "runtimeId" TEXT NOT NULL DEFAULT 'openclaw-runtime',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '[]',
    "maxRiskLevel" TEXT NOT NULL DEFAULT 'medium',
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "traceId" TEXT,
    "approvalSnapshotId" TEXT,
    "policySnapshotVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectorLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CapabilityVersion" (
    "id" TEXT NOT NULL,
    "capabilityId" TEXT NOT NULL,
    "capabilityType" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "inputSchema" JSONB NOT NULL,
    "outputSchema" JSONB NOT NULL,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'active',
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "avgLatencyMs" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "lastHealthCheckAt" TIMESTAMP(3),
    "healthStatus" TEXT NOT NULL DEFAULT 'unknown',
    "changelog" TEXT NOT NULL DEFAULT '',
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedBy" TEXT NOT NULL DEFAULT 'system',
    "deprecatedAt" TIMESTAMP(3),
    "deprecatedBy" TEXT,
    "deprecationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CapabilityVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CapabilityUsageLog" (
    "id" TEXT NOT NULL,
    "capabilityId" TEXT NOT NULL,
    "capabilityType" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "taskId" TEXT,
    "status" TEXT NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "errorCode" TEXT,
    "calledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CapabilityUsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailTemplate" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "variables" TEXT NOT NULL DEFAULT '[]',
    "category" TEXT NOT NULL DEFAULT 'transactional',
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSendLog" (
    "id" TEXT NOT NULL,
    "sendId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "templateId" TEXT,
    "fromAddress" TEXT NOT NULL,
    "toAddresses" TEXT NOT NULL,
    "ccAddresses" TEXT NOT NULL DEFAULT '[]',
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "agentId" TEXT,
    "taskId" TEXT,
    "leaseToken" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailSendLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "planId" TEXT NOT NULL DEFAULT 'free',
    "status" TEXT NOT NULL DEFAULT 'active',
    "stripeSubscriptionId" TEXT,
    "stripeCustomerId" TEXT,
    "stripePriceId" TEXT,
    "currentPeriodStart" TIMESTAMP(3) NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "canceledAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "stripeInvoiceId" TEXT,
    "stripeInvoiceUrl" TEXT,
    "stripeInvoicePdf" TEXT,
    "subscriptionId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "status" TEXT NOT NULL DEFAULT 'open',
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "planName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentMethod" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stripePaymentMethodId" TEXT,
    "brand" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "expMonth" INTEGER NOT NULL,
    "expYear" INTEGER NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'cny',
    "channel" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "qrCodeUrl" TEXT,
    "transactionId" TEXT,
    "paidAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditLedger" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "referenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardLedger" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "rewardType" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "awardedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invite" (
    "id" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "inviteeEmail" TEXT NOT NULL,
    "inviteCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "pointsAwarded" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "registeredAt" TIMESTAMP(3),

    CONSTRAINT "Invite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelUsageRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "product" TEXT NOT NULL DEFAULT 'Chat',
    "source" TEXT,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "totalTokens" INTEGER NOT NULL,
    "creditsUsed" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "campaignId" TEXT,
    "bindingId" TEXT,

    CONSTRAINT "ModelUsageRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Secret" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "encryptedValue" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '["read"]',
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Secret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "theme" TEXT NOT NULL DEFAULT 'dark',
    "language" TEXT NOT NULL DEFAULT 'zh-CN',
    "defaultWorkspaceId" TEXT,
    "notificationSettings" TEXT NOT NULL DEFAULT '{}',
    "quickActionOrder" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PasswordResetToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimePool" (
    "id" TEXT NOT NULL,
    "poolId" TEXT NOT NULL,
    "providerType" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "maxInstances" INTEGER NOT NULL,
    "cpuLimit" DOUBLE PRECISION NOT NULL,
    "memoryLimit" INTEGER NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuntimePool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimeInstance" (
    "id" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "poolId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'starting',
    "containerId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastHeartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuntimeInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimeLease" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL DEFAULT '',
    "workflowRunId" TEXT NOT NULL DEFAULT '',
    "capabilityKey" TEXT,
    "leaseMode" TEXT NOT NULL,
    "providerVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'granted',
    "reason" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuntimeLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimeBinding" (
    "id" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "capabilityKey" TEXT NOT NULL,
    "providerVersion" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "routingPolicy" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuntimeBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimeHeartbeat" (
    "id" TEXT NOT NULL,
    "heartbeatId" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "cpuPct" DOUBLE PRECISION NOT NULL,
    "memoryMb" INTEGER NOT NULL,
    "fdCount" INTEGER NOT NULL DEFAULT 0,
    "queueDepth" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuntimeHeartbeat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuntimeIncident" (
    "id" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "alarmChannel" TEXT,
    "alarmSentAt" TIMESTAMP(3),
    "alarmPayload" JSONB,
    "fallbackStrategy" TEXT,
    "fallbackProviderId" TEXT,
    "switchResult" JSONB,
    "relatedLeaseId" TEXT,
    "relatedCheckpointId" TEXT,
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuntimeIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CircuitBreakerState" (
    "id" TEXT NOT NULL,
    "breakerKey" TEXT NOT NULL DEFAULT 'global',
    "tripped" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "trippedAt" TIMESTAMP(3),
    "trippedBy" TEXT,
    "incidentId" TEXT,
    "resetApprovalCheckpointId" TEXT,
    "resetBy" TEXT,
    "resetAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CircuitBreakerState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IndustryPackInstallation" (
    "id" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "packName" TEXT NOT NULL,
    "packVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'installing',
    "installedCapabilities" TEXT NOT NULL DEFAULT '[]',
    "resolvedDependencies" TEXT NOT NULL DEFAULT '[]',
    "manifest" JSONB NOT NULL,
    "installedAt" TIMESTAMP(3),
    "installedBy" TEXT NOT NULL DEFAULT 'system',
    "uninstalledAt" TIMESTAMP(3),
    "uninstalledBy" TEXT,
    "runtimeDisposers" JSONB,
    "runtimeMountedAt" TIMESTAMP(3),
    "runtimeUnmountedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "signedManifestHash" TEXT,
    "signature" TEXT,
    "signingKeyId" TEXT,
    "schemaDeclarations" JSONB,
    "installedTables" JSONB,
    "previousVersion" TEXT,
    "distributionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IndustryPackInstallation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentMemoryEntry" (
    "id" TEXT NOT NULL,
    "patchId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "sourceTaskId" TEXT NOT NULL,
    "patchLayer" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "ttl" INTEGER NOT NULL,
    "writtenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auditTraceId" TEXT NOT NULL,

    CONSTRAINT "AgentMemoryEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentTaskEvaluation" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "kpiSnapshot" JSONB NOT NULL,
    "baselineSnapshot" JSONB NOT NULL,
    "outcomeLabel" TEXT NOT NULL,
    "failureReason" TEXT,
    "memoryPatchSuggestion" JSONB NOT NULL,
    "humanFeedback" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTaskEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectorSetup" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "encryptedCredentials" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "configuredBy" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectorSetup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_task" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "traceId" TEXT NOT NULL,
    "industryId" TEXT,
    "agentId" TEXT,
    "userId" TEXT NOT NULL,
    "intentType" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "engineType" TEXT NOT NULL,
    "approvalStatus" TEXT NOT NULL DEFAULT 'approved',
    "query" TEXT NOT NULL,
    "targetJson" JSONB NOT NULL DEFAULT '{}',
    "planJson" JSONB NOT NULL DEFAULT '{}',
    "executionStatus" TEXT NOT NULL DEFAULT 'dispatched',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastFailureReason" TEXT,
    "lastErrorMessage" TEXT,
    "idempotencyKey" TEXT,
    "browserProfileId" TEXT,
    "evidencePackId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "search_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchActionReceipt" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "searchTaskId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "engineType" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL,
    "sourceUrls" TEXT NOT NULL DEFAULT '[]',
    "failureReason" TEXT,
    "errorMessage" TEXT,
    "durationMs" INTEGER,
    "cacheHit" BOOLEAN NOT NULL DEFAULT false,
    "accessMode" TEXT,
    "engineId" TEXT,
    "attempt" INTEGER,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchActionReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchEvidenceRecord" (
    "id" TEXT NOT NULL,
    "evidencePackId" TEXT NOT NULL,
    "searchTaskId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "sourceUrls" TEXT NOT NULL DEFAULT '[]',
    "resultSnippets" TEXT NOT NULL DEFAULT '[]',
    "generatedAt" TIMESTAMP(3) NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "status" TEXT NOT NULL DEFAULT 'complete',
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "receiptCompleteness" TEXT NOT NULL DEFAULT 'complete',
    "profileId" TEXT,
    "profileVersion" TEXT,
    "packId" TEXT,
    "packVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchEvidenceRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_cache_entry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "cacheType" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "accessMode" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "title" TEXT,
    "qualityJson" JSONB NOT NULL DEFAULT '{}',
    "evidenceRef" TEXT,
    "etag" TEXT,
    "lastModified" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "forceRefresh" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "search_cache_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrowserProfile" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "targetSites" TEXT NOT NULL DEFAULT '[]',
    "cookieScopes" TEXT NOT NULL DEFAULT '[]',
    "userAgent" TEXT,
    "javaScriptEnabled" BOOLEAN NOT NULL DEFAULT true,
    "encryptedCookies" TEXT,
    "cookieMigratedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "rotationHint" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrowserProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LiveBrowserSession" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "taskId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'starting',
    "engineStack" TEXT NOT NULL DEFAULT 'playwright-stealth+patchright',
    "proxyUrl" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastHeartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "stoppedAt" TIMESTAMP(3),
    "stopReason" TEXT,
    "lastUrl" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveBrowserSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchReport" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "bodyJson" TEXT NOT NULL,
    "sourceUrls" TEXT NOT NULL DEFAULT '[]',
    "taskId" TEXT,
    "messageId" TEXT,
    "schemaVersion" TEXT,
    "workflowRunId" TEXT,
    "traceId" TEXT,
    "reportRevision" TEXT,
    "promptVersion" TEXT,
    "qualityJson" JSONB,
    "presentationStatus" TEXT,
    "previousRevisionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HermesCognitiveSession" (
    "id" TEXT NOT NULL,
    "cognitiveSessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orchestratorAgentId" TEXT,
    "subAgentIds" TEXT NOT NULL DEFAULT '[]',
    "mode" TEXT,
    "goal" TEXT,
    "inputContext" JSONB NOT NULL DEFAULT '{}',
    "mergedOutput" JSONB,
    "status" TEXT NOT NULL DEFAULT 'initializing',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "memoryRefs" JSONB,
    "policySnapshotVersion" TEXT,
    "contextSnapshot" JSONB,
    "failureReason" TEXT,
    "humanInterventionReason" TEXT,
    "agentId" TEXT,
    "userId" TEXT,
    "runtimeLeaseId" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HermesCognitiveSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpenClawDeliverySession" (
    "id" TEXT NOT NULL,
    "deliverySessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channelType" TEXT NOT NULL DEFAULT 'browser',
    "channelId" TEXT,
    "deviceId" TEXT,
    "connectorIds" TEXT NOT NULL DEFAULT '[]',
    "runtimeId" TEXT,
    "leaseId" TEXT,
    "presenceStatus" TEXT NOT NULL DEFAULT 'online',
    "lastHeartbeatAt" TIMESTAMP(3),
    "lastDeliveredAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'opening',
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "userId" TEXT,
    "channelMetadata" JSONB,
    "channelMetadataSchemaVersion" TEXT,
    "workflowSessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OpenClawDeliverySession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowSession" (
    "id" TEXT NOT NULL,
    "workflowSessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "cognitiveSessionId" TEXT,
    "deliverySessionIds" TEXT NOT NULL DEFAULT '[]',
    "taskId" TEXT,
    "industryId" TEXT,
    "agentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserSchedule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "cronExpression" TEXT NOT NULL,
    "targetWorkflowTemplateId" TEXT,
    "templateId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "notifyChannels" JSONB,
    "brandKeywords" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduleExecution" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "triggerType" TEXT NOT NULL DEFAULT 'cron',
    "workflowRunId" TEXT,
    "errorMessage" TEXT,
    "output" TEXT,
    "lastHeartbeatAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduleExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearnedSkillDraft" (
    "id" TEXT NOT NULL,
    "skillDraftId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceWorkflowRunId" TEXT,
    "sourceSkillId" TEXT NOT NULL,
    "proposedBy" "LearnedSkillDraftProposedBy" NOT NULL DEFAULT 'agent',
    "trigger" TEXT NOT NULL,
    "draftContent" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "status" "LearnedSkillDraftStatus" NOT NULL DEFAULT 'pending_review',
    "approvalCheckpointId" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LearnedSkillDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoginAttempt" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoginAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationCode" (
    "id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "targetHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'login',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerificationCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WechatLoginState" (
    "id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'login',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "unionId" TEXT,
    "openId" TEXT,
    "nickname" TEXT,
    "avatar" TEXT,
    "ip" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WechatLoginState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetPolicy" (
    "policyId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "dailyTaskQuota" INTEGER NOT NULL DEFAULT 0,
    "dailyRealLlmCallQuota" INTEGER NOT NULL DEFAULT 0,
    "connectorCallQuota" INTEGER NOT NULL DEFAULT 0,
    "llmNodeWhitelist" TEXT NOT NULL DEFAULT '[]',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetPolicy_pkey" PRIMARY KEY ("policyId")
);

-- CreateTable
CREATE TABLE "InviteCampaign" (
    "campaignId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "targetScenarioIds" TEXT NOT NULL,
    "budgetPolicyId" TEXT NOT NULL,
    "workspaceTemplateId" TEXT,
    "emailRecipients" TEXT NOT NULL DEFAULT '[]',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedReason" TEXT,
    "archivedAt" TIMESTAMP(3),
    "archivedBy" TEXT,
    "archivedPrevStatus" TEXT,

    CONSTRAINT "InviteCampaign_pkey" PRIMARY KEY ("campaignId")
);

-- CreateTable
CREATE TABLE "WaitlistEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailFingerprint" TEXT NOT NULL,
    "company" TEXT,
    "useCase" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL DEFAULT 'CTA',
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewerId" TEXT,
    "rejectReason" TEXT,
    "approvedCampaignId" TEXT,

    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InviteToken" (
    "tokenId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailFingerprint" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "rawTokenEncrypted" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "singleUse" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "redeemedAt" TIMESTAMP(3),
    "redeemedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "expiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InviteToken_pkey" PRIMARY KEY ("tokenId")
);

-- CreateTable
CREATE TABLE "TesterWorkspaceBinding" (
    "bindingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tokenId" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "workflowRunId" TEXT,
    "scenarioId" TEXT,
    "boundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,

    CONSTRAINT "TesterWorkspaceBinding_pkey" PRIMARY KEY ("bindingId")
);

-- CreateTable
CREATE TABLE "InviteOnboardingOutbox" (
    "outboxId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "traceId" TEXT,
    "deadlineAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InviteOnboardingOutbox_pkey" PRIMARY KEY ("outboxId")
);

-- CreateTable
CREATE TABLE "InviteEmailOutbox" (
    "outboxId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "recipientFingerprint" TEXT NOT NULL,
    "recipientEncrypted" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "emailSendId" TEXT,
    "receiptId" TEXT,
    "redeemUrlEncrypted" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InviteEmailOutbox_pkey" PRIMARY KEY ("outboxId")
);

-- CreateTable
CREATE TABLE "InviteRecipientBatch" (
    "batchId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "batchEncrypted" TEXT NOT NULL,
    "fingerprintSet" TEXT NOT NULL DEFAULT '[]',
    "count" INTEGER NOT NULL DEFAULT 0,
    "approvalCheckpointId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "InviteRecipientBatch_pkey" PRIMARY KEY ("batchId")
);

-- CreateTable
CREATE TABLE "FeedbackRecord" (
    "feedbackId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "intent" TEXT NOT NULL DEFAULT 'other',
    "rawContent" TEXT NOT NULL,
    "clarifiedContent" TEXT NOT NULL,
    "llmAnalysis" JSONB,
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeedbackRecord_pkey" PRIMARY KEY ("feedbackId")
);

-- CreateTable
CREATE TABLE "orrix_capability_contracts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "capabilityId" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "lifecycle" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_capability_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_implementations" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "implementationId" TEXT NOT NULL,
    "capabilityId" TEXT NOT NULL,
    "contractVersionRange" TEXT NOT NULL,
    "implementationVersion" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "lifecycle" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_capability_implementations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_policy_bindings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "implementationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL,
    "policySnapshotVersion" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orrix_capability_policy_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_runtime_status" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "implementationId" TEXT NOT NULL,
    "availability" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orrix_capability_runtime_status_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_audit_events" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "eventType" TEXT NOT NULL,
    "capabilityId" TEXT,
    "implementationId" TEXT,
    "actorId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_capability_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_cases" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "idempotencyKey" TEXT NOT NULL,
    "currentEpoch" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deadlineAt" TIMESTAMP(3),

    CONSTRAINT "orrix_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_case_epochs" (
    "id" TEXT NOT NULL,
    "epochId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "epochNo" INTEGER NOT NULL,
    "planId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "summaryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_case_epochs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_case_checkpoints" (
    "id" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "epochNo" INTEGER NOT NULL,
    "frozenVersions" JSONB NOT NULL,
    "contextSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_case_checkpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_case_signals" (
    "id" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "orrix_case_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_assets" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "businessDomain" TEXT NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "retentionPolicyId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "activeVersionId" TEXT,
    "owner" TEXT NOT NULL,
    "aclVersion" TEXT NOT NULL,
    "indexSnapshotId" TEXT,
    "auditTraceId" TEXT NOT NULL,
    "isOfficial" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT NOT NULL DEFAULT 'not_required',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_asset_versions" (
    "id" TEXT NOT NULL,
    "assetVersionId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT,
    "content" TEXT NOT NULL,
    "aclVersion" TEXT NOT NULL,
    "principals" JSONB NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "scanProfile" TEXT NOT NULL,
    "riskFlags" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_asset_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_derivatives" (
    "id" TEXT NOT NULL,
    "derivativeId" TEXT NOT NULL,
    "assetVersionId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "aclVersion" TEXT NOT NULL,
    "principals" JSONB NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "sourceDigest" TEXT NOT NULL,
    "locator" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_derivatives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_index_snapshots" (
    "id" TEXT NOT NULL,
    "indexSnapshotId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "assetVersionIds" JSONB NOT NULL,
    "embeddingModelVersion" TEXT NOT NULL,
    "chunkingPolicyVersion" TEXT NOT NULL,
    "rankingPolicyVersion" TEXT NOT NULL,
    "evaluationReportId" TEXT,
    "approvalId" TEXT,
    "builtAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_index_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_queries" (
    "id" TEXT NOT NULL,
    "queryId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "retrievalMode" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "policySnapshotId" TEXT NOT NULL,
    "indexSnapshotId" TEXT,
    "answerStatus" TEXT NOT NULL,
    "auditTraceId" TEXT NOT NULL,
    "retrievalConfidence" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_queries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_evidence" (
    "id" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "queryId" TEXT NOT NULL,
    "assetVersionId" TEXT NOT NULL,
    "derivativeId" TEXT NOT NULL,
    "locator" JSONB NOT NULL,
    "sourceDigest" TEXT NOT NULL,
    "aclDecisionId" TEXT NOT NULL,
    "relevanceScore" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "industry_packs" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "targetIndustry" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "industry_packs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CuratedPlugin" (
    "pluginId" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "introZh" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "stars" INTEGER NOT NULL DEFAULT 0,
    "category" TEXT NOT NULL DEFAULT 'tools',
    "tags" TEXT NOT NULL DEFAULT '[]',
    "capabilities" TEXT NOT NULL DEFAULT '[]',
    "icon" TEXT NOT NULL DEFAULT '🧩',
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CuratedPlugin_pkey" PRIMARY KEY ("pluginId")
);

-- CreateTable
CREATE TABLE "PluginPromotionApplication" (
    "id" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'community',
    "reason" TEXT,
    "status" "PluginPromotionStatus" NOT NULL DEFAULT 'PENDING',
    "introZh" TEXT,
    "category" TEXT,
    "icon" TEXT,
    "capabilitiesJson" TEXT NOT NULL DEFAULT '[]',
    "tagsJson" TEXT NOT NULL DEFAULT '[]',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginPromotionApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_render_cache" (
    "id" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "topic" TEXT NOT NULL DEFAULT '',
    "body" JSONB NOT NULL,
    "hitCount" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_render_cache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_health_checks" (
    "id" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "serverName" TEXT NOT NULL,
    "transport" TEXT,
    "ok" BOOLEAN NOT NULL,
    "connected" BOOLEAN NOT NULL DEFAULT false,
    "toolsCount" INTEGER NOT NULL DEFAULT 0,
    "resourcesCount" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "error" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "workspaceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_health_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImChannelAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "displayName" TEXT,
    "ingressMode" TEXT NOT NULL DEFAULT 'webhook',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "encryptedCredentials" TEXT NOT NULL,
    "credentialHint" TEXT,
    "projectId" TEXT,
    "agentId" TEXT,
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImChannelAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImUserBinding" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channel" TEXT,
    "platformUserId" TEXT,
    "platformName" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceRole" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "bindCode" TEXT,
    "bindCodeExpireAt" TIMESTAMP(3),
    "boundAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImUserBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImChatMapping" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "projectId" TEXT,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImChatMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImInboundMessage" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "msgType" TEXT NOT NULL DEFAULT 'text',
    "text" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "traceId" TEXT,
    "accountId" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImInboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CronContinuitySnapshot" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'scheduled',
    "cronExpression" TEXT,
    "nextRunAt" TIMESTAMP(3),
    "checkpointId" TEXT,
    "contextPayload" JSONB NOT NULL DEFAULT '{}',
    "lastReceiptId" TEXT,
    "continuityNotes" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CronContinuitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CronHandoffRecord" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "fromInstanceId" TEXT NOT NULL,
    "toInstanceId" TEXT NOT NULL,
    "handoffAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CronHandoffRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compass_proposals" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "packageMode" TEXT NOT NULL,
    "industryId" TEXT NOT NULL DEFAULT '',
    "industryName" TEXT NOT NULL DEFAULT '',
    "surveyMode" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "planMarkdown" TEXT NOT NULL,
    "submissionJson" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "fallbackUsed" BOOLEAN NOT NULL DEFAULT false,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compass_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack_signing_keys" (
    "id" TEXT NOT NULL,
    "keyName" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL DEFAULT 'ed25519',
    "publicKey" TEXT NOT NULL,
    "status" "PackKeyStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pack_signing_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack_data_records" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "collection" TEXT NOT NULL,
    "refKey" TEXT,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pack_data_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_provider_configs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "provider" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "apiKeyRef" TEXT,
    "modelId" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "health" "ProviderHealth" NOT NULL DEFAULT 'unknown',

    CONSTRAINT "model_provider_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operation_outbox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "operation_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "responseRef" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dead_letter_jobs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "error" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "dead_letter_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Workspace_kind_idx" ON "Workspace"("kind");

-- CreateIndex
CREATE INDEX "WorkspaceMember_workspaceId_idx" ON "WorkspaceMember"("workspaceId");

-- CreateIndex
CREATE INDEX "WorkspaceMember_userId_idx" ON "WorkspaceMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceMember_workspaceId_userId_key" ON "WorkspaceMember"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_wechatUnionId_key" ON "User"("wechatUnionId");

-- CreateIndex
CREATE UNIQUE INDEX "User_wechatOpenId_key" ON "User"("wechatOpenId");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Agent_workspaceId_idx" ON "Agent"("workspaceId");

-- CreateIndex
CREATE INDEX "Agent_industryId_idx" ON "Agent"("industryId");

-- CreateIndex
CREATE INDEX "Agent_parentAgentId_idx" ON "Agent"("parentAgentId");

-- CreateIndex
CREATE INDEX "AgentLog_workspaceId_idx" ON "AgentLog"("workspaceId");

-- CreateIndex
CREATE INDEX "AgentLog_agentId_idx" ON "AgentLog"("agentId");

-- CreateIndex
CREATE INDEX "AgentLog_status_idx" ON "AgentLog"("status");

-- CreateIndex
CREATE INDEX "AgentLog_createdAt_idx" ON "AgentLog"("createdAt");

-- CreateIndex
CREATE INDEX "AgentLog_workspaceId_agentId_createdAt_idx" ON "AgentLog"("workspaceId", "agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentLog_workflowRunId_idx" ON "AgentLog"("workflowRunId");

-- CreateIndex
CREATE INDEX "AgentLog_traceId_idx" ON "AgentLog"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "ReasoningTrace_traceId_key" ON "ReasoningTrace"("traceId");

-- CreateIndex
CREATE INDEX "ReasoningTrace_conversationId_createdAt_idx" ON "ReasoningTrace"("conversationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ReasoningTrace_workspaceId_createdAt_idx" ON "ReasoningTrace"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Project_workspaceId_idx" ON "Project"("workspaceId");

-- CreateIndex
CREATE INDEX "Project_status_idx" ON "Project"("status");

-- CreateIndex
CREATE INDEX "Project_type_idx" ON "Project"("type");

-- CreateIndex
CREATE INDEX "Project_workspaceId_createdAt_idx" ON "Project"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Project_workspaceId_status_idx" ON "Project"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "Project_workspaceId_deletedAt_idx" ON "Project"("workspaceId", "deletedAt");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_idx" ON "FileRecord"("workspaceId");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_category_idx" ON "FileRecord"("workspaceId", "category");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_parseStatus_idx" ON "FileRecord"("workspaceId", "parseStatus");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_createdAt_idx" ON "FileRecord"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "FileRecord_deletedAt_idx" ON "FileRecord"("deletedAt");

-- CreateIndex
CREATE INDEX "FileRecord_relatedProjectId_idx" ON "FileRecord"("relatedProjectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectInstruction_projectId_key" ON "ProjectInstruction"("projectId");

-- CreateIndex
CREATE INDEX "ProjectInstruction_workspaceId_idx" ON "ProjectInstruction"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectSkillBinding_projectId_idx" ON "ProjectSkillBinding"("projectId");

-- CreateIndex
CREATE INDEX "ProjectSkillBinding_skillId_idx" ON "ProjectSkillBinding"("skillId");

-- CreateIndex
CREATE INDEX "ProjectSkillBinding_workspaceId_idx" ON "ProjectSkillBinding"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectSkillBinding_approvalStatus_idx" ON "ProjectSkillBinding"("approvalStatus");

-- CreateIndex
CREATE INDEX "ProjectSkillBinding_deletedAt_idx" ON "ProjectSkillBinding"("deletedAt");

-- CreateIndex
CREATE INDEX "ProjectPriorityLink_projectId_idx" ON "ProjectPriorityLink"("projectId");

-- CreateIndex
CREATE INDEX "ProjectPriorityLink_workspaceId_idx" ON "ProjectPriorityLink"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectPriorityLink_deletedAt_idx" ON "ProjectPriorityLink"("deletedAt");

-- CreateIndex
CREATE INDEX "ProjectMember_workspaceId_idx" ON "ProjectMember"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

-- CreateIndex
CREATE INDEX "ProjectMember_agentId_idx" ON "ProjectMember"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectMember_projectId_userId_key" ON "ProjectMember"("projectId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectMember_projectId_agentId_key" ON "ProjectMember"("projectId", "agentId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectDiscussionSession_sessionId_key" ON "ProjectDiscussionSession"("sessionId");

-- CreateIndex
CREATE INDEX "ProjectDiscussionSession_projectId_status_idx" ON "ProjectDiscussionSession"("projectId", "status");

-- CreateIndex
CREATE INDEX "ProjectDiscussionSession_workspaceId_idx" ON "ProjectDiscussionSession"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectDiscussionSession_startedAt_idx" ON "ProjectDiscussionSession"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChatSwarmRun_swarmId_key" ON "ChatSwarmRun"("swarmId");

-- CreateIndex
CREATE INDEX "ChatSwarmRun_workspaceId_status_idx" ON "ChatSwarmRun"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ChatSwarmRun_startedAt_idx" ON "ChatSwarmRun"("startedAt");

-- CreateIndex
CREATE INDEX "Memory_workspaceId_idx" ON "Memory"("workspaceId");

-- CreateIndex
CREATE INDEX "Memory_workspaceId_status_idx" ON "Memory"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "Memory_type_idx" ON "Memory"("type");

-- CreateIndex
CREATE INDEX "Memory_frozen_idx" ON "Memory"("frozen");

-- CreateIndex
CREATE INDEX "Memory_projectId_idx" ON "Memory"("projectId");

-- CreateIndex
CREATE INDEX "Memory_taskId_idx" ON "Memory"("taskId");

-- CreateIndex
CREATE INDEX "Memory_workflowRunId_idx" ON "Memory"("workflowRunId");

-- CreateIndex
CREATE INDEX "MemoryRevision_workspaceId_idx" ON "MemoryRevision"("workspaceId");

-- CreateIndex
CREATE INDEX "MemoryRevision_memoryId_idx" ON "MemoryRevision"("memoryId");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_workspaceId_idx" ON "MemoryAccessLog"("workspaceId");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_workspaceId_hit_idx" ON "MemoryAccessLog"("workspaceId", "hit");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_memoryId_idx" ON "MemoryAccessLog"("memoryId");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_createdAt_idx" ON "MemoryAccessLog"("createdAt");

-- CreateIndex
CREATE INDEX "KnowledgeGap_workspaceId_idx" ON "KnowledgeGap"("workspaceId");

-- CreateIndex
CREATE INDEX "KnowledgeGap_workspaceId_status_idx" ON "KnowledgeGap"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "KnowledgeGap_type_idx" ON "KnowledgeGap"("type");

-- CreateIndex
CREATE INDEX "KnowledgeGap_priority_idx" ON "KnowledgeGap"("priority");

-- CreateIndex
CREATE INDEX "Connector_workspaceId_idx" ON "Connector"("workspaceId");

-- CreateIndex
CREATE INDEX "Skill_workspaceId_idx" ON "Skill"("workspaceId");

-- CreateIndex
CREATE INDEX "Skill_source_idx" ON "Skill"("source");

-- CreateIndex
CREATE UNIQUE INDEX "Skill_workspaceId_name_key" ON "Skill"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "SkillBinding_workspaceId_idx" ON "SkillBinding"("workspaceId");

-- CreateIndex
CREATE INDEX "SkillBinding_agentId_idx" ON "SkillBinding"("agentId");

-- CreateIndex
CREATE INDEX "SkillBinding_skillId_idx" ON "SkillBinding"("skillId");

-- CreateIndex
CREATE INDEX "SkillBinding_approvalStatus_idx" ON "SkillBinding"("approvalStatus");

-- CreateIndex
CREATE INDEX "SkillBinding_orderId_idx" ON "SkillBinding"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "SkillBinding_agentId_skillId_key" ON "SkillBinding"("agentId", "skillId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessProposal_proposalId_key" ON "HarnessProposal"("proposalId");

-- CreateIndex
CREATE INDEX "HarnessProposal_workspaceId_idx" ON "HarnessProposal"("workspaceId");

-- CreateIndex
CREATE INDEX "HarnessProposal_status_idx" ON "HarnessProposal"("status");

-- CreateIndex
CREATE INDEX "HarnessProposal_targetSkillId_idx" ON "HarnessProposal"("targetSkillId");

-- CreateIndex
CREATE INDEX "HarnessProposal_createdAt_idx" ON "HarnessProposal"("createdAt");

-- CreateIndex
CREATE INDEX "HarnessProposal_canaryStartedAt_idx" ON "HarnessProposal"("canaryStartedAt");

-- CreateIndex
CREATE INDEX "HarnessProposal_workspaceId_status_createdAt_idx" ON "HarnessProposal"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "HarnessProposal_workspaceId_createdAt_idx" ON "HarnessProposal"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "HarnessProposal_agentId_approvalStatus_idx" ON "HarnessProposal"("agentId", "approvalStatus");

-- CreateIndex
CREATE INDEX "Conversation_workspaceId_idx" ON "Conversation"("workspaceId");

-- CreateIndex
CREATE INDEX "Conversation_userId_idx" ON "Conversation"("userId");

-- CreateIndex
CREATE INDEX "Conversation_createdAt_idx" ON "Conversation"("createdAt");

-- CreateIndex
CREATE INDEX "Conversation_projectId_humanTakeoverMode_idx" ON "Conversation"("projectId", "humanTakeoverMode");

-- CreateIndex
CREATE INDEX "Conversation_workspaceId_updatedAt_idx" ON "Conversation"("workspaceId", "updatedAt");

-- CreateIndex
CREATE INDEX "Conversation_workspaceId_userId_updatedAt_idx" ON "Conversation"("workspaceId", "userId", "updatedAt");

-- CreateIndex
CREATE INDEX "ConversationMessage_workspaceId_idx" ON "ConversationMessage"("workspaceId");

-- CreateIndex
CREATE INDEX "ConversationMessage_conversationId_idx" ON "ConversationMessage"("conversationId");

-- CreateIndex
CREATE INDEX "ConversationMessage_createdAt_idx" ON "ConversationMessage"("createdAt");

-- CreateIndex
CREATE INDEX "ConversationMessage_taskId_idx" ON "ConversationMessage"("taskId");

-- CreateIndex
CREATE INDEX "ConversationMessage_workflowRunId_idx" ON "ConversationMessage"("workflowRunId");

-- CreateIndex
CREATE INDEX "ConversationMessage_traceId_idx" ON "ConversationMessage"("traceId");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_idx" ON "AuditLog"("workspaceId");

-- CreateIndex
CREATE INDEX "AuditLog_status_idx" ON "AuditLog"("status");

-- CreateIndex
CREATE INDEX "AuditLog_automationLevel_idx" ON "AuditLog"("automationLevel");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_action_createdAt_idx" ON "AuditLog"("workspaceId", "action", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_createdAt_idx" ON "AuditLog"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_workflowRunId_idx" ON "AuditLog"("workflowRunId");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_traceId_idx" ON "AuditLog"("workspaceId", "traceId");

-- CreateIndex
CREATE INDEX "AuditLog_targetType_targetId_createdAt_idx" ON "AuditLog"("targetType", "targetId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_traceId_idx" ON "AuditLog"("traceId");

-- CreateIndex
CREATE INDEX "AnswerSnapshot_workspaceId_idx" ON "AnswerSnapshot"("workspaceId");

-- CreateIndex
CREATE INDEX "AnswerSnapshot_workspaceId_conversationId_idx" ON "AnswerSnapshot"("workspaceId", "conversationId");

-- CreateIndex
CREATE INDEX "AnswerSnapshot_workspaceId_answerId_idx" ON "AnswerSnapshot"("workspaceId", "answerId");

-- CreateIndex
CREATE INDEX "AnswerSnapshot_traceId_idx" ON "AnswerSnapshot"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSnapshot_requestId_key" ON "AnswerSnapshot"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionProposal_proposalId_key" ON "ExecutionProposal"("proposalId");

-- CreateIndex
CREATE INDEX "ExecutionProposal_workspaceId_answerId_idx" ON "ExecutionProposal"("workspaceId", "answerId");

-- CreateIndex
CREATE INDEX "ExecutionProposal_workspaceId_conversationId_idx" ON "ExecutionProposal"("workspaceId", "conversationId");

-- CreateIndex
CREATE INDEX "ExecutionProposal_workspaceId_status_idx" ON "ExecutionProposal"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ExecutionProposal_auditTraceId_idx" ON "ExecutionProposal"("auditTraceId");

-- CreateIndex
CREATE INDEX "ExecutionProposal_taskId_idx" ON "ExecutionProposal"("taskId");

-- CreateIndex
CREATE INDEX "ExecutionProposal_workflowRunId_idx" ON "ExecutionProposal"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionProposal_workspaceId_idempotencyKey_key" ON "ExecutionProposal"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "ExecutionProposalEvent_workspaceId_proposalId_createdAt_idx" ON "ExecutionProposalEvent"("workspaceId", "proposalId", "createdAt");

-- CreateIndex
CREATE INDEX "ExecutionProposalEvent_traceId_idx" ON "ExecutionProposalEvent"("traceId");

-- CreateIndex
CREATE INDEX "ExecutionProposalEvidenceLink_workspaceId_proposalId_idx" ON "ExecutionProposalEvidenceLink"("workspaceId", "proposalId");

-- CreateIndex
CREATE INDEX "ExecutionProposalEvidenceLink_evidenceId_idx" ON "ExecutionProposalEvidenceLink"("evidenceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionProposalEvidenceLink_proposalId_evidenceId_key" ON "ExecutionProposalEvidenceLink"("proposalId", "evidenceId");

-- CreateIndex
CREATE INDEX "EvolutionLog_workspaceId_idx" ON "EvolutionLog"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ToolRegistry_name_key" ON "ToolRegistry"("name");

-- CreateIndex
CREATE INDEX "ToolRegistry_workspaceId_idx" ON "ToolRegistry"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ToolGrant_token_key" ON "ToolGrant"("token");

-- CreateIndex
CREATE INDEX "ToolGrant_workspaceId_idx" ON "ToolGrant"("workspaceId");

-- CreateIndex
CREATE INDEX "Workflow_workspaceId_idx" ON "Workflow"("workspaceId");

-- CreateIndex
CREATE INDEX "Workflow_status_idx" ON "Workflow"("status");

-- CreateIndex
CREATE INDEX "Workflow_industryId_idx" ON "Workflow"("industryId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRun_runId_key" ON "WorkflowRun"("runId");

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_status_createdAt_idx" ON "WorkflowRun"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "WorkflowRun_workflowId_status_idx" ON "WorkflowRun"("workflowId", "status");

-- CreateIndex
CREATE INDEX "WorkflowRun_workflowId_workspaceId_createdAt_idx" ON "WorkflowRun"("workflowId", "workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_createdAt_idx" ON "WorkflowRun"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_startedAt_idx" ON "WorkflowRun"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_profileId_idx" ON "WorkflowRun"("workspaceId", "profileId");

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_packId_idx" ON "WorkflowRun"("workspaceId", "packId");

-- CreateIndex
CREATE INDEX "WorkflowRun_projectId_idx" ON "WorkflowRun"("projectId");

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_agentId_status_startedAt_idx" ON "WorkflowRun"("workspaceId", "agentId", "status", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "WorkflowRun_status_lastHeartbeatAt_idx" ON "WorkflowRun"("status", "lastHeartbeatAt");

-- CreateIndex
CREATE INDEX "WorkflowNodeRun_workspaceId_idx" ON "WorkflowNodeRun"("workspaceId");

-- CreateIndex
CREATE INDEX "WorkflowNodeRun_runId_idx" ON "WorkflowNodeRun"("runId");

-- CreateIndex
CREATE INDEX "WorkflowNodeRun_status_idx" ON "WorkflowNodeRun"("status");

-- CreateIndex
CREATE UNIQUE INDEX "StepRun_stepId_key" ON "StepRun"("stepId");

-- CreateIndex
CREATE INDEX "StepRun_runId_status_idx" ON "StepRun"("runId", "status");

-- CreateIndex
CREATE INDEX "StepRun_workspaceId_nodeType_idx" ON "StepRun"("workspaceId", "nodeType");

-- CreateIndex
CREATE INDEX "StepRun_workspaceId_status_createdAt_idx" ON "StepRun"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "StepRun_workspaceId_createdAt_idx" ON "StepRun"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "StepRun_status_startedAt_idx" ON "StepRun"("status", "startedAt");

-- CreateIndex
CREATE INDEX "StepRun_status_lastHeartbeatAt_idx" ON "StepRun"("status", "lastHeartbeatAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrchestrationSession_sessionId_key" ON "OrchestrationSession"("sessionId");

-- CreateIndex
CREATE INDEX "OrchestrationSession_workspaceId_status_idx" ON "OrchestrationSession"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "OrchestrationSession_workflowRunId_idx" ON "OrchestrationSession"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "SubAgentTask_taskId_key" ON "SubAgentTask"("taskId");

-- CreateIndex
CREATE INDEX "SubAgentTask_sessionId_status_idx" ON "SubAgentTask"("sessionId", "status");

-- CreateIndex
CREATE INDEX "SubAgentTask_agentId_status_idx" ON "SubAgentTask"("agentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AgentMessage_messageId_key" ON "AgentMessage"("messageId");

-- CreateIndex
CREATE INDEX "AgentMessage_sessionId_messageType_idx" ON "AgentMessage"("sessionId", "messageType");

-- CreateIndex
CREATE INDEX "AgentMessage_taskId_idx" ON "AgentMessage"("taskId");

-- CreateIndex
CREATE INDEX "Task_workspaceId_status_idx" ON "Task"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "Task_workspaceId_createdAt_idx" ON "Task"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Task_projectId_idx" ON "Task"("projectId");

-- CreateIndex
CREATE INDEX "Report_workspaceId_generatedAt_idx" ON "Report"("workspaceId", "generatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalCheckpoint_checkpointId_key" ON "ApprovalCheckpoint"("checkpointId");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_workspaceId_decision_idx" ON "ApprovalCheckpoint"("workspaceId", "decision");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_proposalId_idx" ON "ApprovalCheckpoint"("proposalId");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_taskId_idx" ON "ApprovalCheckpoint"("taskId");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_entityType_entityId_idx" ON "ApprovalCheckpoint"("entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryPlan_planId_key" ON "DeliveryPlan"("planId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_workspaceId_status_idx" ON "DeliveryPlan"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "DeliveryPlan_taskId_idx" ON "DeliveryPlan"("taskId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_workflowRunId_idx" ON "DeliveryPlan"("workflowRunId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_parentPlanId_idx" ON "DeliveryPlan"("parentPlanId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_auditTraceId_idx" ON "DeliveryPlan"("auditTraceId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryRecord_recordId_key" ON "DeliveryRecord"("recordId");

-- CreateIndex
CREATE INDEX "DeliveryRecord_workspaceId_status_idx" ON "DeliveryRecord"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "DeliveryRecord_workflowRunId_idx" ON "DeliveryRecord"("workflowRunId");

-- CreateIndex
CREATE INDEX "DeliveryRecord_taskId_idx" ON "DeliveryRecord"("taskId");

-- CreateIndex
CREATE INDEX "DeliveryRecord_planId_idx" ON "DeliveryRecord"("planId");

-- CreateIndex
CREATE INDEX "DeliveryRecord_traceId_idx" ON "DeliveryRecord"("traceId");

-- CreateIndex
CREATE INDEX "DeliveryRecord_rollbackStatus_idx" ON "DeliveryRecord"("rollbackStatus");

-- CreateIndex
CREATE UNIQUE INDEX "AcceptanceCriterion_criterionId_key" ON "AcceptanceCriterion"("criterionId");

-- CreateIndex
CREATE INDEX "AcceptanceCriterion_recordId_idx" ON "AcceptanceCriterion"("recordId");

-- CreateIndex
CREATE INDEX "AcceptanceCriterion_workspaceId_status_idx" ON "AcceptanceCriterion"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RollbackRecord_rollbackId_key" ON "RollbackRecord"("rollbackId");

-- CreateIndex
CREATE INDEX "RollbackRecord_workspaceId_status_idx" ON "RollbackRecord"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "RollbackRecord_workflowRunId_idx" ON "RollbackRecord"("workflowRunId");

-- CreateIndex
CREATE INDEX "RollbackRecord_taskId_idx" ON "RollbackRecord"("taskId");

-- CreateIndex
CREATE INDEX "RollbackRecord_deliveryRecordId_idx" ON "RollbackRecord"("deliveryRecordId");

-- CreateIndex
CREATE INDEX "RollbackRecord_traceId_idx" ON "RollbackRecord"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimeApprovalExecution_checkpointId_key" ON "RuntimeApprovalExecution"("checkpointId");

-- CreateIndex
CREATE INDEX "RuntimeApprovalExecution_workspaceId_executionStatus_idx" ON "RuntimeApprovalExecution"("workspaceId", "executionStatus");

-- CreateIndex
CREATE INDEX "RuntimeApprovalExecution_workspaceId_createdAt_idx" ON "RuntimeApprovalExecution"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessSnapshot_snapshotId_key" ON "HarnessSnapshot"("snapshotId");

-- CreateIndex
CREATE INDEX "HarnessSnapshot_workspaceId_agentId_status_idx" ON "HarnessSnapshot"("workspaceId", "agentId", "status");

-- CreateIndex
CREATE INDEX "HarnessSnapshot_proposalId_idx" ON "HarnessSnapshot"("proposalId");

-- CreateIndex
CREATE INDEX "HarnessSnapshot_workflowRunId_idx" ON "HarnessSnapshot"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessCanary_canaryId_key" ON "HarnessCanary"("canaryId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessCanary_proposalId_key" ON "HarnessCanary"("proposalId");

-- CreateIndex
CREATE INDEX "HarnessCanary_workspaceId_status_idx" ON "HarnessCanary"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "HarnessCanary_agentId_status_idx" ON "HarnessCanary"("agentId", "status");

-- CreateIndex
CREATE INDEX "HarnessCanary_workflowRunId_idx" ON "HarnessCanary"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessRollback_rollbackId_key" ON "HarnessRollback"("rollbackId");

-- CreateIndex
CREATE INDEX "HarnessRollback_workspaceId_status_idx" ON "HarnessRollback"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "HarnessRollback_canaryId_idx" ON "HarnessRollback"("canaryId");

-- CreateIndex
CREATE INDEX "HarnessRollback_agentId_idx" ON "HarnessRollback"("agentId");

-- CreateIndex
CREATE INDEX "HarnessRollback_workflowRunId_idx" ON "HarnessRollback"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "ActionReceipt_receiptId_key" ON "ActionReceipt"("receiptId");

-- CreateIndex
CREATE INDEX "ActionReceipt_workspaceId_taskId_idx" ON "ActionReceipt"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ActionReceipt_workspaceId_workflowRunId_idx" ON "ActionReceipt"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE INDEX "ActionReceipt_workspaceId_connectorId_createdAt_idx" ON "ActionReceipt"("workspaceId", "connectorId", "createdAt");

-- CreateIndex
CREATE INDEX "ActionReceipt_idempotencyKey_idx" ON "ActionReceipt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ActionReceipt_traceId_idx" ON "ActionReceipt"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionSummary_summaryId_key" ON "ExecutionSummary"("summaryId");

-- CreateIndex
CREATE INDEX "ExecutionSummary_workspaceId_taskId_idx" ON "ExecutionSummary"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ExecutionSummary_workspaceId_workflowRunId_idx" ON "ExecutionSummary"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "EvaluationReport_reportId_key" ON "EvaluationReport"("reportId");

-- CreateIndex
CREATE INDEX "EvaluationReport_workspaceId_taskId_idx" ON "EvaluationReport"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "EvaluationReport_workspaceId_workflowRunId_idx" ON "EvaluationReport"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE INDEX "EvaluationReport_workspaceId_status_idx" ON "EvaluationReport"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "EvaluationReport_workflowRunId_idx" ON "EvaluationReport"("workflowRunId");

-- CreateIndex
CREATE INDEX "EvaluationReport_evidencePackId_idx" ON "EvaluationReport"("evidencePackId");

-- CreateIndex
CREATE INDEX "EvaluationReport_workspaceId_profileId_idx" ON "EvaluationReport"("workspaceId", "profileId");

-- CreateIndex
CREATE INDEX "EvaluationReport_workspaceId_packId_idx" ON "EvaluationReport"("workspaceId", "packId");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionEvent_eventId_key" ON "ExecutionEvent"("eventId");

-- CreateIndex
CREATE INDEX "ExecutionEvent_workspaceId_workflowRunId_idx" ON "ExecutionEvent"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE INDEX "ExecutionEvent_workflowRunId_idx" ON "ExecutionEvent"("workflowRunId");

-- CreateIndex
CREATE INDEX "ExecutionEvent_eventType_status_idx" ON "ExecutionEvent"("eventType", "status");

-- CreateIndex
CREATE INDEX "ExecutionEvent_workspaceId_taskId_idx" ON "ExecutionEvent"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ExecutionEvent_receiptHash_idx" ON "ExecutionEvent"("receiptHash");

-- CreateIndex
CREATE INDEX "TaskEnvelope_workspaceId_workflowRunId_idx" ON "TaskEnvelope"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE INDEX "TaskEnvelope_workspaceId_taskId_idx" ON "TaskEnvelope"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "TaskEnvelope_idempotencyKey_idx" ON "TaskEnvelope"("idempotencyKey");

-- CreateIndex
CREATE INDEX "TaskEnvelope_traceId_idx" ON "TaskEnvelope"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskEnvelope_workspaceId_idempotencyKey_key" ON "TaskEnvelope"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "Artifact_workspaceId_createdAt_idx" ON "Artifact"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Artifact_taskId_idx" ON "Artifact"("taskId");

-- CreateIndex
CREATE INDEX "Artifact_workflowRunId_idx" ON "Artifact"("workflowRunId");

-- CreateIndex
CREATE INDEX "Artifact_receiptHash_idx" ON "Artifact"("receiptHash");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactRecord_artifactId_key" ON "ArtifactRecord"("artifactId");

-- CreateIndex
CREATE INDEX "ArtifactRecord_workspaceId_createdAt_idx" ON "ArtifactRecord"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ArtifactRecord_taskId_idx" ON "ArtifactRecord"("taskId");

-- CreateIndex
CREATE INDEX "ArtifactRecord_workflowRunId_idx" ON "ArtifactRecord"("workflowRunId");

-- CreateIndex
CREATE INDEX "ArtifactRecord_status_idx" ON "ArtifactRecord"("status");

-- CreateIndex
CREATE INDEX "ArtifactRecord_receiptHash_idx" ON "ArtifactRecord"("receiptHash");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactRecord_taskId_workflowRunId_idempotencyKey_key" ON "ArtifactRecord"("taskId", "workflowRunId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactAccessGrant_grantId_key" ON "ArtifactAccessGrant"("grantId");

-- CreateIndex
CREATE INDEX "ArtifactAccessGrant_workspaceId_artifactId_idx" ON "ArtifactAccessGrant"("workspaceId", "artifactId");

-- CreateIndex
CREATE INDEX "ArtifactAccessGrant_actor_status_idx" ON "ArtifactAccessGrant"("actor", "status");

-- CreateIndex
CREATE INDEX "ArtifactAccessGrant_expiresAt_idx" ON "ArtifactAccessGrant"("expiresAt");

-- CreateIndex
CREATE INDEX "ArtifactIntegrityCheck_workspaceId_artifactId_idx" ON "ArtifactIntegrityCheck"("workspaceId", "artifactId");

-- CreateIndex
CREATE INDEX "ArtifactIntegrityCheck_verified_idx" ON "ArtifactIntegrityCheck"("verified");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorLease_leaseId_key" ON "ConnectorLease"("leaseId");

-- CreateIndex
CREATE INDEX "ConnectorLease_workspaceId_connectorId_idx" ON "ConnectorLease"("workspaceId", "connectorId");

-- CreateIndex
CREATE INDEX "ConnectorLease_workspaceId_taskId_idx" ON "ConnectorLease"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ConnectorLease_status_idx" ON "ConnectorLease"("status");

-- CreateIndex
CREATE INDEX "ConnectorLease_traceId_idx" ON "ConnectorLease"("traceId");

-- CreateIndex
CREATE INDEX "ConnectorLease_approvalSnapshotId_idx" ON "ConnectorLease"("approvalSnapshotId");

-- CreateIndex
CREATE INDEX "CapabilityVersion_workspaceId_capabilityType_status_idx" ON "CapabilityVersion"("workspaceId", "capabilityType", "status");

-- CreateIndex
CREATE INDEX "CapabilityVersion_capabilityId_status_idx" ON "CapabilityVersion"("capabilityId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CapabilityVersion_capabilityId_version_key" ON "CapabilityVersion"("capabilityId", "version");

-- CreateIndex
CREATE INDEX "CapabilityUsageLog_capabilityId_calledAt_idx" ON "CapabilityUsageLog"("capabilityId", "calledAt");

-- CreateIndex
CREATE INDEX "CapabilityUsageLog_workspaceId_calledAt_idx" ON "CapabilityUsageLog"("workspaceId", "calledAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailTemplate_templateId_key" ON "EmailTemplate"("templateId");

-- CreateIndex
CREATE INDEX "EmailTemplate_workspaceId_category_status_idx" ON "EmailTemplate"("workspaceId", "category", "status");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSendLog_sendId_key" ON "EmailSendLog"("sendId");

-- CreateIndex
CREATE INDEX "EmailSendLog_workspaceId_status_createdAt_idx" ON "EmailSendLog"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "EmailSendLog_connectorId_createdAt_idx" ON "EmailSendLog"("connectorId", "createdAt");

-- CreateIndex
CREATE INDEX "Subscription_userId_idx" ON "Subscription"("userId");

-- CreateIndex
CREATE INDEX "Subscription_workspaceId_idx" ON "Subscription"("workspaceId");

-- CreateIndex
CREATE INDEX "Subscription_stripeCustomerId_idx" ON "Subscription"("stripeCustomerId");

-- CreateIndex
CREATE INDEX "Subscription_status_idx" ON "Subscription"("status");

-- CreateIndex
CREATE INDEX "Invoice_userId_idx" ON "Invoice"("userId");

-- CreateIndex
CREATE INDEX "Invoice_workspaceId_idx" ON "Invoice"("workspaceId");

-- CreateIndex
CREATE INDEX "Invoice_status_idx" ON "Invoice"("status");

-- CreateIndex
CREATE INDEX "PaymentMethod_userId_idx" ON "PaymentMethod"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_orderNo_key" ON "PaymentOrder"("orderNo");

-- CreateIndex
CREATE INDEX "PaymentOrder_userId_createdAt_idx" ON "PaymentOrder"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentOrder_workspaceId_status_idx" ON "PaymentOrder"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "PaymentOrder_orderNo_idx" ON "PaymentOrder"("orderNo");

-- CreateIndex
CREATE INDEX "CreditLedger_userId_createdAt_idx" ON "CreditLedger"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "CreditLedger_workspaceId_type_idx" ON "CreditLedger"("workspaceId", "type");

-- CreateIndex
CREATE INDEX "RewardLedger_userId_idx" ON "RewardLedger"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardLedger_userId_taskId_key" ON "RewardLedger"("userId", "taskId");

-- CreateIndex
CREATE UNIQUE INDEX "Invite_inviteCode_key" ON "Invite"("inviteCode");

-- CreateIndex
CREATE INDEX "Invite_inviterId_createdAt_idx" ON "Invite"("inviterId", "createdAt");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_workspaceId_createdAt_idx" ON "ModelUsageRecord"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_userId_createdAt_idx" ON "ModelUsageRecord"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_model_createdAt_idx" ON "ModelUsageRecord"("model", "createdAt");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_campaignId_idx" ON "ModelUsageRecord"("campaignId");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_bindingId_idx" ON "ModelUsageRecord"("bindingId");

-- CreateIndex
CREATE INDEX "Secret_userId_idx" ON "Secret"("userId");

-- CreateIndex
CREATE INDEX "Secret_workspaceId_idx" ON "Secret"("workspaceId");

-- CreateIndex
CREATE INDEX "ApiKey_userId_idx" ON "ApiKey"("userId");

-- CreateIndex
CREATE INDEX "ApiKey_workspaceId_idx" ON "ApiKey"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "UserPreference_userId_key" ON "UserPreference"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetToken_token_key" ON "PasswordResetToken"("token");

-- CreateIndex
CREATE INDEX "PasswordResetToken_userId_idx" ON "PasswordResetToken"("userId");

-- CreateIndex
CREATE INDEX "PasswordResetToken_token_idx" ON "PasswordResetToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimePool_poolId_key" ON "RuntimePool"("poolId");

-- CreateIndex
CREATE INDEX "RuntimePool_workspaceId_idx" ON "RuntimePool"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimeInstance_runtimeId_key" ON "RuntimeInstance"("runtimeId");

-- CreateIndex
CREATE INDEX "RuntimeInstance_workspaceId_idx" ON "RuntimeInstance"("workspaceId");

-- CreateIndex
CREATE INDEX "RuntimeInstance_poolId_idx" ON "RuntimeInstance"("poolId");

-- CreateIndex
CREATE INDEX "RuntimeInstance_status_idx" ON "RuntimeInstance"("status");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimeLease_leaseId_key" ON "RuntimeLease"("leaseId");

-- CreateIndex
CREATE INDEX "RuntimeLease_workspaceId_idx" ON "RuntimeLease"("workspaceId");

-- CreateIndex
CREATE INDEX "RuntimeLease_runtimeId_idx" ON "RuntimeLease"("runtimeId");

-- CreateIndex
CREATE INDEX "RuntimeLease_status_idx" ON "RuntimeLease"("status");

-- CreateIndex
CREATE INDEX "RuntimeLease_workspaceId_status_idx" ON "RuntimeLease"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "RuntimeLease_workspaceId_capabilityKey_idx" ON "RuntimeLease"("workspaceId", "capabilityKey");

-- CreateIndex
CREATE INDEX "RuntimeLease_sessionId_idx" ON "RuntimeLease"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimeBinding_bindingId_key" ON "RuntimeBinding"("bindingId");

-- CreateIndex
CREATE INDEX "RuntimeBinding_workspaceId_idx" ON "RuntimeBinding"("workspaceId");

-- CreateIndex
CREATE INDEX "RuntimeBinding_capabilityKey_idx" ON "RuntimeBinding"("capabilityKey");

-- CreateIndex
CREATE INDEX "RuntimeBinding_workspaceId_capabilityKey_idx" ON "RuntimeBinding"("workspaceId", "capabilityKey");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimeHeartbeat_heartbeatId_key" ON "RuntimeHeartbeat"("heartbeatId");

-- CreateIndex
CREATE INDEX "RuntimeHeartbeat_workspaceId_idx" ON "RuntimeHeartbeat"("workspaceId");

-- CreateIndex
CREATE INDEX "RuntimeHeartbeat_runtimeId_idx" ON "RuntimeHeartbeat"("runtimeId");

-- CreateIndex
CREATE INDEX "RuntimeHeartbeat_recordedAt_idx" ON "RuntimeHeartbeat"("recordedAt");

-- CreateIndex
CREATE INDEX "RuntimeHeartbeat_status_recordedAt_idx" ON "RuntimeHeartbeat"("status", "recordedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RuntimeIncident_incidentId_key" ON "RuntimeIncident"("incidentId");

-- CreateIndex
CREATE INDEX "RuntimeIncident_workspaceId_idx" ON "RuntimeIncident"("workspaceId");

-- CreateIndex
CREATE INDEX "RuntimeIncident_runtimeId_idx" ON "RuntimeIncident"("runtimeId");

-- CreateIndex
CREATE INDEX "RuntimeIncident_severity_idx" ON "RuntimeIncident"("severity");

-- CreateIndex
CREATE INDEX "RuntimeIncident_status_idx" ON "RuntimeIncident"("status");

-- CreateIndex
CREATE INDEX "RuntimeIncident_openedAt_idx" ON "RuntimeIncident"("openedAt");

-- CreateIndex
CREATE INDEX "RuntimeIncident_workspaceId_status_idx" ON "RuntimeIncident"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "RuntimeIncident_workspaceId_severity_status_idx" ON "RuntimeIncident"("workspaceId", "severity", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CircuitBreakerState_breakerKey_key" ON "CircuitBreakerState"("breakerKey");

-- CreateIndex
CREATE UNIQUE INDEX "IndustryPackInstallation_installationId_key" ON "IndustryPackInstallation"("installationId");

-- CreateIndex
CREATE INDEX "IndustryPackInstallation_workspaceId_status_idx" ON "IndustryPackInstallation"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "IndustryPackInstallation_packId_idx" ON "IndustryPackInstallation"("packId");

-- CreateIndex
CREATE UNIQUE INDEX "IndustryPackInstallation_workspaceId_packId_packVersion_key" ON "IndustryPackInstallation"("workspaceId", "packId", "packVersion");

-- CreateIndex
CREATE UNIQUE INDEX "AgentMemoryEntry_patchId_key" ON "AgentMemoryEntry"("patchId");

-- CreateIndex
CREATE INDEX "AgentMemoryEntry_agentId_patchLayer_idx" ON "AgentMemoryEntry"("agentId", "patchLayer");

-- CreateIndex
CREATE INDEX "AgentMemoryEntry_auditTraceId_idx" ON "AgentMemoryEntry"("auditTraceId");

-- CreateIndex
CREATE INDEX "AgentTaskEvaluation_agentId_executedAt_idx" ON "AgentTaskEvaluation"("agentId", "executedAt");

-- CreateIndex
CREATE INDEX "AgentTaskEvaluation_workflowRunId_idx" ON "AgentTaskEvaluation"("workflowRunId");

-- CreateIndex
CREATE INDEX "ConnectorSetup_workspaceId_idx" ON "ConnectorSetup"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorSetup_workspaceId_connectorId_key" ON "ConnectorSetup"("workspaceId", "connectorId");

-- CreateIndex
CREATE UNIQUE INDEX "search_task_taskId_key" ON "search_task"("taskId");

-- CreateIndex
CREATE INDEX "search_task_workspaceId_executionStatus_idx" ON "search_task"("workspaceId", "executionStatus");

-- CreateIndex
CREATE INDEX "search_task_workflowRunId_idx" ON "search_task"("workflowRunId");

-- CreateIndex
CREATE INDEX "search_task_traceId_idx" ON "search_task"("traceId");

-- CreateIndex
CREATE INDEX "search_task_userId_idx" ON "search_task"("userId");

-- CreateIndex
CREATE INDEX "search_task_riskLevel_idx" ON "search_task"("riskLevel");

-- CreateIndex
CREATE INDEX "search_task_browserProfileId_idx" ON "search_task"("browserProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_idempotency_key_unique_idx" ON "search_task"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "SearchActionReceipt_receiptId_key" ON "SearchActionReceipt"("receiptId");

-- CreateIndex
CREATE INDEX "SearchActionReceipt_workspaceId_searchTaskId_idx" ON "SearchActionReceipt"("workspaceId", "searchTaskId");

-- CreateIndex
CREATE INDEX "SearchActionReceipt_workflowRunId_idx" ON "SearchActionReceipt"("workflowRunId");

-- CreateIndex
CREATE INDEX "SearchActionReceipt_searchTaskId_idx" ON "SearchActionReceipt"("searchTaskId");

-- CreateIndex
CREATE UNIQUE INDEX "SearchEvidenceRecord_evidencePackId_key" ON "SearchEvidenceRecord"("evidencePackId");

-- CreateIndex
CREATE UNIQUE INDEX "SearchEvidenceRecord_searchTaskId_key" ON "SearchEvidenceRecord"("searchTaskId");

-- CreateIndex
CREATE INDEX "SearchEvidenceRecord_workspaceId_searchTaskId_idx" ON "SearchEvidenceRecord"("workspaceId", "searchTaskId");

-- CreateIndex
CREATE INDEX "SearchEvidenceRecord_workflowRunId_idx" ON "SearchEvidenceRecord"("workflowRunId");

-- CreateIndex
CREATE INDEX "SearchEvidenceRecord_workspaceId_status_idx" ON "SearchEvidenceRecord"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "SearchEvidenceRecord_workspaceId_profileId_idx" ON "SearchEvidenceRecord"("workspaceId", "profileId");

-- CreateIndex
CREATE UNIQUE INDEX "search_cache_entry_cacheKey_key" ON "search_cache_entry"("cacheKey");

-- CreateIndex
CREATE INDEX "search_cache_entry_workspaceId_cacheType_idx" ON "search_cache_entry"("workspaceId", "cacheType");

-- CreateIndex
CREATE INDEX "search_cache_entry_workspaceId_sourceUrl_idx" ON "search_cache_entry"("workspaceId", "sourceUrl");

-- CreateIndex
CREATE INDEX "search_cache_entry_expiresAt_idx" ON "search_cache_entry"("expiresAt");

-- CreateIndex
CREATE INDEX "search_cache_entry_contentHash_idx" ON "search_cache_entry"("contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "BrowserProfile_profileId_key" ON "BrowserProfile"("profileId");

-- CreateIndex
CREATE INDEX "BrowserProfile_workspaceId_ownerUserId_idx" ON "BrowserProfile"("workspaceId", "ownerUserId");

-- CreateIndex
CREATE INDEX "BrowserProfile_status_idx" ON "BrowserProfile"("status");

-- CreateIndex
CREATE UNIQUE INDEX "BrowserProfile_workspaceId_ownerUserId_name_key" ON "BrowserProfile"("workspaceId", "ownerUserId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "LiveBrowserSession_sessionId_key" ON "LiveBrowserSession"("sessionId");

-- CreateIndex
CREATE INDEX "LiveBrowserSession_workspaceId_userId_status_idx" ON "LiveBrowserSession"("workspaceId", "userId", "status");

-- CreateIndex
CREATE INDEX "LiveBrowserSession_profileId_idx" ON "LiveBrowserSession"("profileId");

-- CreateIndex
CREATE INDEX "LiveBrowserSession_workflowRunId_idx" ON "LiveBrowserSession"("workflowRunId");

-- CreateIndex
CREATE INDEX "LiveBrowserSession_expiresAt_idx" ON "LiveBrowserSession"("expiresAt");

-- CreateIndex
CREATE INDEX "SearchReport_workspaceId_ownerUserId_createdAt_idx" ON "SearchReport"("workspaceId", "ownerUserId", "createdAt");

-- CreateIndex
CREATE INDEX "SearchReport_workspaceId_idx" ON "SearchReport"("workspaceId");

-- CreateIndex
CREATE INDEX "SearchReport_workflowRunId_idx" ON "SearchReport"("workflowRunId");

-- CreateIndex
CREATE INDEX "SearchReport_traceId_idx" ON "SearchReport"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "HermesCognitiveSession_cognitiveSessionId_key" ON "HermesCognitiveSession"("cognitiveSessionId");

-- CreateIndex
CREATE INDEX "HermesCognitiveSession_workspaceId_idx" ON "HermesCognitiveSession"("workspaceId");

-- CreateIndex
CREATE INDEX "HermesCognitiveSession_workspaceId_status_idx" ON "HermesCognitiveSession"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "HermesCognitiveSession_workspaceId_agentId_idx" ON "HermesCognitiveSession"("workspaceId", "agentId");

-- CreateIndex
CREATE INDEX "HermesCognitiveSession_runtimeLeaseId_idx" ON "HermesCognitiveSession"("runtimeLeaseId");

-- CreateIndex
CREATE UNIQUE INDEX "OpenClawDeliverySession_deliverySessionId_key" ON "OpenClawDeliverySession"("deliverySessionId");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_workspaceId_idx" ON "OpenClawDeliverySession"("workspaceId");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_workspaceId_status_idx" ON "OpenClawDeliverySession"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_workspaceId_channelType_idx" ON "OpenClawDeliverySession"("workspaceId", "channelType");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_workspaceId_channelType_status_idx" ON "OpenClawDeliverySession"("workspaceId", "channelType", "status");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_runtimeId_idx" ON "OpenClawDeliverySession"("runtimeId");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_leaseId_idx" ON "OpenClawDeliverySession"("leaseId");

-- CreateIndex
CREATE INDEX "OpenClawDeliverySession_workflowSessionId_idx" ON "OpenClawDeliverySession"("workflowSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowSession_workflowSessionId_key" ON "WorkflowSession"("workflowSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowSession_workflowRunId_key" ON "WorkflowSession"("workflowRunId");

-- CreateIndex
CREATE INDEX "WorkflowSession_workspaceId_idx" ON "WorkflowSession"("workspaceId");

-- CreateIndex
CREATE INDEX "WorkflowSession_workspaceId_status_idx" ON "WorkflowSession"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "WorkflowSession_workspaceId_cognitiveSessionId_idx" ON "WorkflowSession"("workspaceId", "cognitiveSessionId");

-- CreateIndex
CREATE INDEX "WorkflowSession_workspaceId_agentId_idx" ON "WorkflowSession"("workspaceId", "agentId");

-- CreateIndex
CREATE INDEX "WorkflowSession_taskId_idx" ON "WorkflowSession"("taskId");

-- CreateIndex
CREATE INDEX "WorkflowSession_industryId_idx" ON "WorkflowSession"("industryId");

-- CreateIndex
CREATE INDEX "UserSchedule_workspaceId_idx" ON "UserSchedule"("workspaceId");

-- CreateIndex
CREATE INDEX "UserSchedule_workspaceId_enabled_idx" ON "UserSchedule"("workspaceId", "enabled");

-- CreateIndex
CREATE INDEX "ScheduleExecution_workspaceId_triggeredAt_idx" ON "ScheduleExecution"("workspaceId", "triggeredAt");

-- CreateIndex
CREATE INDEX "ScheduleExecution_scheduleId_triggeredAt_idx" ON "ScheduleExecution"("scheduleId", "triggeredAt");

-- CreateIndex
CREATE INDEX "ScheduleExecution_status_triggeredAt_idx" ON "ScheduleExecution"("status", "triggeredAt");

-- CreateIndex
CREATE INDEX "ScheduleExecution_status_lastHeartbeatAt_idx" ON "ScheduleExecution"("status", "lastHeartbeatAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearnedSkillDraft_skillDraftId_key" ON "LearnedSkillDraft"("skillDraftId");

-- CreateIndex
CREATE INDEX "LearnedSkillDraft_workspaceId_status_idx" ON "LearnedSkillDraft"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "LearnedSkillDraft_sourceSkillId_idx" ON "LearnedSkillDraft"("sourceSkillId");

-- CreateIndex
CREATE INDEX "LearnedSkillDraft_sourceWorkflowRunId_idx" ON "LearnedSkillDraft"("sourceWorkflowRunId");

-- CreateIndex
CREATE INDEX "LearnedSkillDraft_approvalCheckpointId_idx" ON "LearnedSkillDraft"("approvalCheckpointId");

-- CreateIndex
CREATE INDEX "LoginAttempt_email_createdAt_idx" ON "LoginAttempt"("email", "createdAt");

-- CreateIndex
CREATE INDEX "LoginAttempt_email_success_idx" ON "LoginAttempt"("email", "success");

-- CreateIndex
CREATE INDEX "LoginAttempt_ip_createdAt_idx" ON "LoginAttempt"("ip", "createdAt");

-- CreateIndex
CREATE INDEX "VerificationCode_target_purpose_createdAt_idx" ON "VerificationCode"("target", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "VerificationCode_expiresAt_idx" ON "VerificationCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "WechatLoginState_state_key" ON "WechatLoginState"("state");

-- CreateIndex
CREATE INDEX "WechatLoginState_status_expiresAt_idx" ON "WechatLoginState"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "BudgetPolicy_workspaceId_idx" ON "BudgetPolicy"("workspaceId");

-- CreateIndex
CREATE INDEX "BudgetPolicy_workspaceId_isDefault_idx" ON "BudgetPolicy"("workspaceId", "isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetPolicy_policyId_key" ON "BudgetPolicy"("policyId");

-- CreateIndex
CREATE INDEX "InviteCampaign_workspaceId_idx" ON "InviteCampaign"("workspaceId");

-- CreateIndex
CREATE INDEX "InviteCampaign_workspaceId_status_idx" ON "InviteCampaign"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "InviteCampaign_budgetPolicyId_idx" ON "InviteCampaign"("budgetPolicyId");

-- CreateIndex
CREATE INDEX "InviteCampaign_expiresAt_idx" ON "InviteCampaign"("expiresAt");

-- CreateIndex
CREATE INDEX "InviteCampaign_workspaceId_archivedAt_idx" ON "InviteCampaign"("workspaceId", "archivedAt");

-- CreateIndex
CREATE INDEX "WaitlistEntry_status_idx" ON "WaitlistEntry"("status");

-- CreateIndex
CREATE INDEX "WaitlistEntry_reviewedAt_idx" ON "WaitlistEntry"("reviewedAt");

-- CreateIndex
CREATE INDEX "WaitlistEntry_workspaceId_status_idx" ON "WaitlistEntry"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WaitlistEntry_workspaceId_email_key" ON "WaitlistEntry"("workspaceId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "InviteToken_tokenHash_key" ON "InviteToken"("tokenHash");

-- CreateIndex
CREATE INDEX "InviteToken_campaignId_idx" ON "InviteToken"("campaignId");

-- CreateIndex
CREATE INDEX "InviteToken_email_idx" ON "InviteToken"("email");

-- CreateIndex
CREATE INDEX "InviteToken_status_idx" ON "InviteToken"("status");

-- CreateIndex
CREATE INDEX "InviteToken_expiresAt_idx" ON "InviteToken"("expiresAt");

-- CreateIndex
CREATE INDEX "InviteToken_status_expiresAt_idx" ON "InviteToken"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "TesterWorkspaceBinding_workspaceId_idx" ON "TesterWorkspaceBinding"("workspaceId");

-- CreateIndex
CREATE INDEX "TesterWorkspaceBinding_campaignId_idx" ON "TesterWorkspaceBinding"("campaignId");

-- CreateIndex
CREATE INDEX "TesterWorkspaceBinding_tokenId_idx" ON "TesterWorkspaceBinding"("tokenId");

-- CreateIndex
CREATE INDEX "TesterWorkspaceBinding_workflowRunId_idx" ON "TesterWorkspaceBinding"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "TesterWorkspaceBinding_userId_campaignId_key" ON "TesterWorkspaceBinding"("userId", "campaignId");

-- CreateIndex
CREATE INDEX "InviteOnboardingOutbox_workspaceId_idx" ON "InviteOnboardingOutbox"("workspaceId");

-- CreateIndex
CREATE INDEX "InviteOnboardingOutbox_status_nextRetryAt_idx" ON "InviteOnboardingOutbox"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "InviteOnboardingOutbox_campaignId_idx" ON "InviteOnboardingOutbox"("campaignId");

-- CreateIndex
CREATE INDEX "InviteOnboardingOutbox_tokenId_idx" ON "InviteOnboardingOutbox"("tokenId");

-- CreateIndex
CREATE INDEX "InviteOnboardingOutbox_taskId_idx" ON "InviteOnboardingOutbox"("taskId");

-- CreateIndex
CREATE INDEX "InviteOnboardingOutbox_traceId_idx" ON "InviteOnboardingOutbox"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "InviteEmailOutbox_idempotencyKey_key" ON "InviteEmailOutbox"("idempotencyKey");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_workspaceId_idx" ON "InviteEmailOutbox"("workspaceId");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_status_nextRetryAt_idx" ON "InviteEmailOutbox"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_campaignId_idx" ON "InviteEmailOutbox"("campaignId");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_tokenId_idx" ON "InviteEmailOutbox"("tokenId");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_taskId_idx" ON "InviteEmailOutbox"("taskId");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_emailSendId_idx" ON "InviteEmailOutbox"("emailSendId");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_receiptId_idx" ON "InviteEmailOutbox"("receiptId");

-- CreateIndex
CREATE INDEX "InviteEmailOutbox_recipientFingerprint_idx" ON "InviteEmailOutbox"("recipientFingerprint");

-- CreateIndex
CREATE INDEX "InviteRecipientBatch_workspaceId_idx" ON "InviteRecipientBatch"("workspaceId");

-- CreateIndex
CREATE INDEX "InviteRecipientBatch_campaignId_idx" ON "InviteRecipientBatch"("campaignId");

-- CreateIndex
CREATE INDEX "InviteRecipientBatch_approvalCheckpointId_idx" ON "InviteRecipientBatch"("approvalCheckpointId");

-- CreateIndex
CREATE INDEX "InviteRecipientBatch_consumedAt_idx" ON "InviteRecipientBatch"("consumedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InviteRecipientBatch_workspaceId_campaignId_approvalCheckpo_key" ON "InviteRecipientBatch"("workspaceId", "campaignId", "approvalCheckpointId");

-- CreateIndex
CREATE INDEX "FeedbackRecord_workspaceId_idx" ON "FeedbackRecord"("workspaceId");

-- CreateIndex
CREATE INDEX "FeedbackRecord_userId_idx" ON "FeedbackRecord"("userId");

-- CreateIndex
CREATE INDEX "FeedbackRecord_status_idx" ON "FeedbackRecord"("status");

-- CreateIndex
CREATE INDEX "FeedbackRecord_createdAt_idx" ON "FeedbackRecord"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_capability_contracts_workspaceId_capabilityId_contrac_key" ON "orrix_capability_contracts"("workspaceId", "capabilityId", "contractVersion");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_capability_implementations_workspaceId_implementation_key" ON "orrix_capability_implementations"("workspaceId", "implementationId", "implementationVersion");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_capability_policy_bindings_workspaceId_implementation_key" ON "orrix_capability_policy_bindings"("workspaceId", "implementationId", "policySnapshotVersion");

-- CreateIndex
CREATE INDEX "orrix_capability_runtime_status_workspaceId_implementationI_idx" ON "orrix_capability_runtime_status"("workspaceId", "implementationId", "observedAt");

-- CreateIndex
CREATE INDEX "orrix_capability_audit_events_workspaceId_eventType_created_idx" ON "orrix_capability_audit_events"("workspaceId", "eventType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_cases_caseId_key" ON "orrix_cases"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_cases_idempotencyKey_key" ON "orrix_cases"("idempotencyKey");

-- CreateIndex
CREATE INDEX "orrix_cases_workspaceId_status_idx" ON "orrix_cases"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "orrix_cases_status_deadlineAt_idx" ON "orrix_cases"("status", "deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_epochs_epochId_key" ON "orrix_case_epochs"("epochId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_epochs_caseId_epochNo_key" ON "orrix_case_epochs"("caseId", "epochNo");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_checkpoints_checkpointId_key" ON "orrix_case_checkpoints"("checkpointId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_checkpoints_caseId_epochNo_key" ON "orrix_case_checkpoints"("caseId", "epochNo");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_signals_signalId_key" ON "orrix_case_signals"("signalId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_signals_idempotencyKey_key" ON "orrix_case_signals"("idempotencyKey");

-- CreateIndex
CREATE INDEX "orrix_case_signals_caseId_type_idx" ON "orrix_case_signals"("caseId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_assets_assetId_key" ON "knowledge_assets"("assetId");

-- CreateIndex
CREATE INDEX "knowledge_assets_tenantId_status_idx" ON "knowledge_assets"("tenantId", "status");

-- CreateIndex
CREATE INDEX "knowledge_assets_tenantId_createdAt_idx" ON "knowledge_assets"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_asset_versions_assetVersionId_key" ON "knowledge_asset_versions"("assetVersionId");

-- CreateIndex
CREATE INDEX "knowledge_asset_versions_assetId_idx" ON "knowledge_asset_versions"("assetId");

-- CreateIndex
CREATE INDEX "knowledge_asset_versions_tenantId_idx" ON "knowledge_asset_versions"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_derivatives_derivativeId_key" ON "knowledge_derivatives"("derivativeId");

-- CreateIndex
CREATE INDEX "knowledge_derivatives_assetVersionId_idx" ON "knowledge_derivatives"("assetVersionId");

-- CreateIndex
CREATE INDEX "knowledge_derivatives_tenantId_idx" ON "knowledge_derivatives"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_index_snapshots_indexSnapshotId_key" ON "knowledge_index_snapshots"("indexSnapshotId");

-- CreateIndex
CREATE INDEX "knowledge_index_snapshots_tenantId_status_idx" ON "knowledge_index_snapshots"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_queries_queryId_key" ON "knowledge_queries"("queryId");

-- CreateIndex
CREATE INDEX "knowledge_queries_tenantId_createdAt_idx" ON "knowledge_queries"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_evidence_evidenceId_key" ON "knowledge_evidence"("evidenceId");

-- CreateIndex
CREATE INDEX "knowledge_evidence_queryId_idx" ON "knowledge_evidence"("queryId");

-- CreateIndex
CREATE UNIQUE INDEX "industry_packs_code_key" ON "industry_packs"("code");

-- CreateIndex
CREATE INDEX "PluginPromotionApplication_pluginId_idx" ON "PluginPromotionApplication"("pluginId");

-- CreateIndex
CREATE INDEX "PluginPromotionApplication_status_idx" ON "PluginPromotionApplication"("status");

-- CreateIndex
CREATE UNIQUE INDEX "research_render_cache_cacheKey_key" ON "research_render_cache"("cacheKey");

-- CreateIndex
CREATE INDEX "research_render_cache_workspaceId_idx" ON "research_render_cache"("workspaceId");

-- CreateIndex
CREATE INDEX "research_render_cache_expiresAt_idx" ON "research_render_cache"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "research_render_cache_workspaceId_cacheKey_key" ON "research_render_cache"("workspaceId", "cacheKey");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_health_checks_checkId_key" ON "mcp_health_checks"("checkId");

-- CreateIndex
CREATE INDEX "mcp_health_checks_serverName_createdAt_idx" ON "mcp_health_checks"("serverName", "createdAt");

-- CreateIndex
CREATE INDEX "mcp_health_checks_createdAt_idx" ON "mcp_health_checks"("createdAt");

-- CreateIndex
CREATE INDEX "mcp_health_checks_workspaceId_idx" ON "mcp_health_checks"("workspaceId");

-- CreateIndex
CREATE INDEX "ImChannelAccount_channel_enabled_idx" ON "ImChannelAccount"("channel", "enabled");

-- CreateIndex
CREATE INDEX "ImChannelAccount_projectId_idx" ON "ImChannelAccount"("projectId");

-- CreateIndex
CREATE INDEX "ImChannelAccount_agentId_idx" ON "ImChannelAccount"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "ImChannelAccount_workspaceId_channel_key" ON "ImChannelAccount"("workspaceId", "channel");

-- CreateIndex
CREATE INDEX "ImUserBinding_workspaceId_userId_idx" ON "ImUserBinding"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "ImUserBinding_userId_idx" ON "ImUserBinding"("userId");

-- CreateIndex
CREATE INDEX "ImUserBinding_workspaceId_status_idx" ON "ImUserBinding"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ImUserBinding_bindCode_status_idx" ON "ImUserBinding"("bindCode", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ImUserBinding_channel_platformUserId_key" ON "ImUserBinding"("channel", "platformUserId");

-- CreateIndex
CREATE INDEX "ImChatMapping_workspaceId_idx" ON "ImChatMapping"("workspaceId");

-- CreateIndex
CREATE INDEX "ImChatMapping_bindingId_idx" ON "ImChatMapping"("bindingId");

-- CreateIndex
CREATE INDEX "ImChatMapping_conversationId_idx" ON "ImChatMapping"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "ImChatMapping_channel_chatId_key" ON "ImChatMapping"("channel", "chatId");

-- CreateIndex
CREATE INDEX "ImInboundMessage_status_createdAt_idx" ON "ImInboundMessage"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ImInboundMessage_chatId_createdAt_idx" ON "ImInboundMessage"("chatId", "createdAt");

-- CreateIndex
CREATE INDEX "ImInboundMessage_accountId_idx" ON "ImInboundMessage"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "ImInboundMessage_channel_messageId_key" ON "ImInboundMessage"("channel", "messageId");

-- CreateIndex
CREATE UNIQUE INDEX "CronContinuitySnapshot_snapshotId_key" ON "CronContinuitySnapshot"("snapshotId");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_workspaceId_state_idx" ON "CronContinuitySnapshot"("workspaceId", "state");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_scheduleId_capturedAt_idx" ON "CronContinuitySnapshot"("scheduleId", "capturedAt");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_taskId_idx" ON "CronContinuitySnapshot"("taskId");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_lastReceiptId_idx" ON "CronContinuitySnapshot"("lastReceiptId");

-- CreateIndex
CREATE INDEX "CronHandoffRecord_snapshotId_idx" ON "CronHandoffRecord"("snapshotId");

-- CreateIndex
CREATE INDEX "CronHandoffRecord_toInstanceId_handoffAt_idx" ON "CronHandoffRecord"("toInstanceId", "handoffAt");

-- CreateIndex
CREATE INDEX "compass_proposals_workspaceId_createdAt_idx" ON "compass_proposals"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "compass_proposals_projectId_idx" ON "compass_proposals"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "pack_signing_keys_keyName_key" ON "pack_signing_keys"("keyName");

-- CreateIndex
CREATE INDEX "pack_data_records_workspaceId_packId_collection_idx" ON "pack_data_records"("workspaceId", "packId", "collection");

-- CreateIndex
CREATE INDEX "pack_data_records_packId_collection_refKey_idx" ON "pack_data_records"("packId", "collection", "refKey");

-- CreateIndex
CREATE INDEX "model_provider_configs_provider_enabled_priority_idx" ON "model_provider_configs"("provider", "enabled", "priority");

-- CreateIndex
CREATE INDEX "operation_outbox_status_nextRetryAt_idx" ON "operation_outbox"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "operation_outbox_workspaceId_aggregateType_aggregateId_idx" ON "operation_outbox"("workspaceId", "aggregateType", "aggregateId");

-- CreateIndex
CREATE INDEX "idempotency_keys_expiresAt_idx" ON "idempotency_keys"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_workspaceId_scope_key_key" ON "idempotency_keys"("workspaceId", "scope", "key");

-- CreateIndex
CREATE INDEX "dead_letter_jobs_status_createdAt_idx" ON "dead_letter_jobs"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "WorkspaceSettings" ADD CONSTRAINT "WorkspaceSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_parentAgentId_fkey" FOREIGN KEY ("parentAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentLog" ADD CONSTRAINT "AgentLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentLog" ADD CONSTRAINT "AgentLog_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileRecord" ADD CONSTRAINT "FileRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileRecord" ADD CONSTRAINT "FileRecord_relatedProjectId_fkey" FOREIGN KEY ("relatedProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectInstruction" ADD CONSTRAINT "ProjectInstruction_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSkillBinding" ADD CONSTRAINT "ProjectSkillBinding_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSkillBinding" ADD CONSTRAINT "ProjectSkillBinding_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectPriorityLink" ADD CONSTRAINT "ProjectPriorityLink_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectDiscussionSession" ADD CONSTRAINT "ProjectDiscussionSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectDiscussionSession" ADD CONSTRAINT "ProjectDiscussionSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSwarmRun" ADD CONSTRAINT "ChatSwarmRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_workflowRunId_fkey" FOREIGN KEY ("workflowRunId") REFERENCES "WorkflowRun"("runId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRevision" ADD CONSTRAINT "MemoryRevision_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRevision" ADD CONSTRAINT "MemoryRevision_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "Memory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryAccessLog" ADD CONSTRAINT "MemoryAccessLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryAccessLog" ADD CONSTRAINT "MemoryAccessLog_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "Memory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeGap" ADD CONSTRAINT "KnowledgeGap_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Connector" ADD CONSTRAINT "Connector_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Skill" ADD CONSTRAINT "Skill_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillBinding" ADD CONSTRAINT "SkillBinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillBinding" ADD CONSTRAINT "SkillBinding_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillBinding" ADD CONSTRAINT "SkillBinding_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarnessProposal" ADD CONSTRAINT "HarnessProposal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationMessage" ADD CONSTRAINT "ConversationMessage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationMessage" ADD CONSTRAINT "ConversationMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerSnapshot" ADD CONSTRAINT "AnswerSnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionProposalEvent" ADD CONSTRAINT "ExecutionProposalEvent_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "ExecutionProposal"("proposalId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionProposalEvidenceLink" ADD CONSTRAINT "ExecutionProposalEvidenceLink_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "ExecutionProposal"("proposalId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvolutionLog" ADD CONSTRAINT "EvolutionLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolRegistry" ADD CONSTRAINT "ToolRegistry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolGrant" ADD CONSTRAINT "ToolGrant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolGrant" ADD CONSTRAINT "ToolGrant_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "ToolRegistry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowNodeRun" ADD CONSTRAINT "WorkflowNodeRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowNodeRun" ADD CONSTRAINT "WorkflowNodeRun_runId_fkey" FOREIGN KEY ("runId") REFERENCES "WorkflowRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StepRun" ADD CONSTRAINT "StepRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StepRun" ADD CONSTRAINT "StepRun_runId_fkey" FOREIGN KEY ("runId") REFERENCES "WorkflowRun"("runId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubAgentTask" ADD CONSTRAINT "SubAgentTask_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "OrchestrationSession"("sessionId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcceptanceCriterion" ADD CONSTRAINT "AcceptanceCriterion_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "DeliveryRecord"("recordId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeApprovalExecution" ADD CONSTRAINT "RuntimeApprovalExecution_checkpointId_fkey" FOREIGN KEY ("checkpointId") REFERENCES "ApprovalCheckpoint"("checkpointId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimePool" ADD CONSTRAINT "RuntimePool_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeInstance" ADD CONSTRAINT "RuntimeInstance_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "RuntimePool"("poolId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeInstance" ADD CONSTRAINT "RuntimeInstance_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeLease" ADD CONSTRAINT "RuntimeLease_runtimeId_fkey" FOREIGN KEY ("runtimeId") REFERENCES "RuntimeInstance"("runtimeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeLease" ADD CONSTRAINT "RuntimeLease_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeBinding" ADD CONSTRAINT "RuntimeBinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeHeartbeat" ADD CONSTRAINT "RuntimeHeartbeat_runtimeId_fkey" FOREIGN KEY ("runtimeId") REFERENCES "RuntimeInstance"("runtimeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeHeartbeat" ADD CONSTRAINT "RuntimeHeartbeat_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeIncident" ADD CONSTRAINT "RuntimeIncident_runtimeId_fkey" FOREIGN KEY ("runtimeId") REFERENCES "RuntimeInstance"("runtimeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuntimeIncident" ADD CONSTRAINT "RuntimeIncident_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_task" ADD CONSTRAINT "search_task_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_task" ADD CONSTRAINT "search_task_browserProfileId_fkey" FOREIGN KEY ("browserProfileId") REFERENCES "BrowserProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_task" ADD CONSTRAINT "search_task_workflowRunId_fkey" FOREIGN KEY ("workflowRunId") REFERENCES "WorkflowRun"("runId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchActionReceipt" ADD CONSTRAINT "SearchActionReceipt_searchTaskId_fkey" FOREIGN KEY ("searchTaskId") REFERENCES "search_task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchEvidenceRecord" ADD CONSTRAINT "SearchEvidenceRecord_searchTaskId_fkey" FOREIGN KEY ("searchTaskId") REFERENCES "search_task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_cache_entry" ADD CONSTRAINT "search_cache_entry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrowserProfile" ADD CONSTRAINT "BrowserProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiveBrowserSession" ADD CONSTRAINT "LiveBrowserSession_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "BrowserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiveBrowserSession" ADD CONSTRAINT "LiveBrowserSession_workflowRunId_fkey" FOREIGN KEY ("workflowRunId") REFERENCES "WorkflowRun"("runId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchReport" ADD CONSTRAINT "SearchReport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HermesCognitiveSession" ADD CONSTRAINT "HermesCognitiveSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpenClawDeliverySession" ADD CONSTRAINT "OpenClawDeliverySession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowSession" ADD CONSTRAINT "WorkflowSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowSession" ADD CONSTRAINT "WorkflowSession_cognitiveSessionId_fkey" FOREIGN KEY ("cognitiveSessionId") REFERENCES "HermesCognitiveSession"("cognitiveSessionId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserSchedule" ADD CONSTRAINT "UserSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleExecution" ADD CONSTRAINT "ScheduleExecution_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "UserSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearnedSkillDraft" ADD CONSTRAINT "LearnedSkillDraft_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetPolicy" ADD CONSTRAINT "BudgetPolicy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteCampaign" ADD CONSTRAINT "InviteCampaign_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteCampaign" ADD CONSTRAINT "InviteCampaign_budgetPolicyId_fkey" FOREIGN KEY ("budgetPolicyId") REFERENCES "BudgetPolicy"("policyId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_approvedCampaignId_fkey" FOREIGN KEY ("approvedCampaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteToken" ADD CONSTRAINT "InviteToken_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TesterWorkspaceBinding" ADD CONSTRAINT "TesterWorkspaceBinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TesterWorkspaceBinding" ADD CONSTRAINT "TesterWorkspaceBinding_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TesterWorkspaceBinding" ADD CONSTRAINT "TesterWorkspaceBinding_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "InviteToken"("tokenId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteOnboardingOutbox" ADD CONSTRAINT "InviteOnboardingOutbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteOnboardingOutbox" ADD CONSTRAINT "InviteOnboardingOutbox_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteOnboardingOutbox" ADD CONSTRAINT "InviteOnboardingOutbox_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "InviteToken"("tokenId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteEmailOutbox" ADD CONSTRAINT "InviteEmailOutbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteEmailOutbox" ADD CONSTRAINT "InviteEmailOutbox_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteEmailOutbox" ADD CONSTRAINT "InviteEmailOutbox_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "InviteToken"("tokenId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteRecipientBatch" ADD CONSTRAINT "InviteRecipientBatch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteRecipientBatch" ADD CONSTRAINT "InviteRecipientBatch_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_render_cache" ADD CONSTRAINT "research_render_cache_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CronContinuitySnapshot" ADD CONSTRAINT "CronContinuitySnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

