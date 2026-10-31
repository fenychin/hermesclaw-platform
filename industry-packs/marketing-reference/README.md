# marketing-reference 参考素材库

抓取 [higgsfield.ai/marketing-studio](https://higgsfield.ai/marketing-studio) 页面全部公开图像 / 视频参考模板，
作为「营销参考模板包」的本地参考封面库，供 `/growth/templates` 列表展示与逐一替换。

## 目录结构

```
industry-packs/marketing-reference/
├── assets/                    # 素材正本（manifest.json + 分组目录）
│   ├── manifest.json          # 结构化清单（名称/类目/尺寸/sha256/源地址/模板映射）
│   ├── presets/<类目>/        # 页面精选模板卡（12 条，与 templates/*.yaml 一一映射）
│   ├── styles/<类目>/         # 全量样式目录（206 条：product_shots / poster / ugc / ads …）
│   └── hero/                  # 页面分类横幅（图 + 视频）
├── scripts/sync-reference-assets.mjs   # 抓取/下载/生成 manifest/同步 public 一体化脚本
└── templates/*.yaml           # 218 条模板合同（首批 12 条精选 + 206 条全量样式 mr-sty-*，
                              #   cover.source=reference-local 指向上述素材）
```

`apps/web/src/app/marketing-reference/[...path]/route.ts` 以只读方式提供 `assets/`，前端经
`/marketing-reference/<相对路径>` 访问与下载。

## 重新抓取 / 更新库

```bash
node industry-packs/marketing-reference/scripts/sync-reference-assets.mjs
```

- 幂等：本地字节一致的文件跳过；`--force` 强制重下；`--no-public` 只更新正本。
- 页面 SSR 变体不稳定，脚本会多抓合并（最多 6 次）直至凑齐精选目录。

## 替换为自产素材（正式商用前必须）

1. 将自产素材放入 `assets/` 对应目录（或新目录），重跑同步脚本刷新 manifest；
2. 更新 `templates/<code>.yaml` 的 `cover.referenceAsset` / `referenceVideo` 指向新素材；
3. 上传自产封面到素材库（`/growth/assets`）后在模板上回填 `coverAssetId`（P9-2 真实封面链路）。

## 内容合规

全部素材源自第三方公开页面，仅作内部参考占位与结构学习（manifest 内逐条记录 `sourceUrl`）；
禁止直接商用或对外分发，替换完成前模板 policy 的 `noReferenceReplication` 基线保持不变。
