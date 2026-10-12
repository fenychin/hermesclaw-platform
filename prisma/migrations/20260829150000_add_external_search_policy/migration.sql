-- AlterTable: WorkspaceSettings 外发搜索引擎治理（G5 租户开关）
-- externalSearchProvider: 外部搜索引擎外发开关（TinyFish/Tavily/Exa），默认全开
-- externalSearchClassificationCeiling: 外发分级阈值，默认 PUBLIC（仅 PUBLIC 级查询可外发）
ALTER TABLE "WorkspaceSettings" ADD COLUMN "externalSearchProvider" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "externalSearchClassificationCeiling" TEXT NOT NULL DEFAULT 'PUBLIC';