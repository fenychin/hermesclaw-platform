-- ORRIX OS industry-intelligence 包 · demo seed（B3.3）
-- 执行前替换 {{workspaceId}}；幂等（ON CONFLICT DO NOTHING）。
INSERT INTO "pack_industry_intelligence"."market_intelligence"
  ("id","workspaceId","type","title","summary","source","credibility","impactLevel","suggestedAction","publishedAt","createdAt")
VALUES
  ('intel-seed-001','{{workspaceId}}','market','东南亚市场需求上行','区域制造业 PMI 连续三月回升，带动零部件询盘增长。','ORRIX Seed',0.9,'mid','关注区域渠道补货节奏，准备重点 SKU 备货计划。',NOW() - INTERVAL '1 day',NOW()),
  ('intel-seed-002','{{workspaceId}}','logistics','海运运价短期波动','主要航线运价周环比上涨，舱位趋紧。','ORRIX Seed',0.85,'high','提前锁定两周舱位，复核 CIF 报价中的运费预算。',NOW() - INTERVAL '2 day',NOW())
ON CONFLICT ("id") DO NOTHING;
