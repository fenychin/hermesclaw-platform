# Compass 行业字典 × GICS 映射

> 底座只保留行业无关的诊断引擎；行业分类统一收敛到 **GICS 11 个 Sector**。
> 与行业包 manifest 的 `gics` 字段使用同一套 sector 键。

## 1. 映射表

代码：`apps/web/src/lib/compass/gics.ts`（`GICS_SECTORS` + `INDUSTRY_GICS_MAP`）。

- 香港 Top 20、内地/美国/英国 Top 10 共 **50 个细分行业**，100% 映射到 11 个 GICS Sector；
- 每个映射含 `sector / sectorName / industryGroup / vertical`；
- 诊断页选中行业后展示 GICS 徽标；
- 测试 `gics.test.ts` 锁定覆盖率与关键业态语义，防止后续新增行业漏映射。

## 2. 用途

| 场景 | 用法 |
|---|---|
| 行业包分类 | manifest `gics.sector` 与诊断结果同键，便于按行业推荐包 |
| 行业包筛选/展示 | `/industry-packs` 按 GICS Sector 分组 |
| 诊断报告 | 行业 → GICS → 推荐能力组合 |

## 3. 约束

- 本文件是公共分类元数据，**不包含任何具体行业业务数据**；
- 新增 Compass 行业必须同时更新 `INDUSTRY_GICS_MAP` 并通过测试；
- 行业包只按 GICS 声明分类，不新增自定义行业枚举。
