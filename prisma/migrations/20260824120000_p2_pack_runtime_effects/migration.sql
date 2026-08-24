-- P2: Pack Runtime Context 双轨执行（docs/pack-runtime-context-design.md §3.3）
-- IndustryPackInstallation 扩展 Runtime 轨挂载记录：
--   runtimeDisposers   disposer 元数据数组 [{ effectIndex, disposerId, mountedAt }]，
--                      函数本体存于进程内 disposerStore（不可序列化）
--   runtimeMountedAt   Runtime 轨最近一次挂载时间
--   runtimeUnmountedAt Runtime 轨最近一次卸载时间
ALTER TABLE "IndustryPackInstallation" ADD COLUMN "runtimeDisposers" JSONB,
ADD COLUMN     "runtimeMountedAt" TIMESTAMP(3),
ADD COLUMN     "runtimeUnmountedAt" TIMESTAMP(3);
