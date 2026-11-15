-- 项目空间行业分类 + 描述独立列（P1-5 / P2-11，2026-10-29 审查修复批次）
-- additive only：仅新增可空列，不修改任何既有列（§13.5 部署前置检查清单约定）
--   - Project.industryId ← 诊断罗盘行业业态 ID（lib/compass/country-industry-const.ts 字典），
--     新建/编辑/诊断 promote 链路写入；此前该值被 ProjectCreateSchema（无此字段）静默丢弃
--   - Project.description ← 独立描述列；历史行由 productLine 回填（route.ts 曾将 description
--     借用塞入 productLine 存储往返），productLine 保留原值不清空，零破坏
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "industryId" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "description" TEXT;

-- 历史数据回填：曾走 description → productLine hack 的行，把语义正确的描述找回来
UPDATE "Project"
SET "description" = "productLine"
WHERE "description" IS NULL
  AND "productLine" IS NOT NULL
  AND "productLine" <> '';
