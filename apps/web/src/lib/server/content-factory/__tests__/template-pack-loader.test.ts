// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import fs from "fs"
import os from "os"
import path from "path"
import {
  loadTemplatePackFiles,
  loadPackManifest,
  clearTemplatePackCache,
  TemplatePackError,
} from "../template-pack-loader"

const MINIMAL_VALID = `code: ft-product-hero-01
name: 外贸产品主图展示
category: product_shot
objective: 突出产品外观与核心卖点
requiredSlots:
  - key: product_asset
    label: 产品素材
outputContract:
  deliverables:
    - image_jpg
policy:
  copyright:
    noReferenceReplication: true
  brandPresence:
    product_logo_visible: true
  humanReviewRequired: true
`

const FULL_VALID = `code: ft-inquiry-hook-01
name: 外贸询盘钩子视频
category: ugc_video
channels:
  - linkedin
  - alibaba
aspectRatio: "9:16"
durationSec: 30
cover:
  source: placeholder
  note: MVP 占位封面，真实封面 AI 生成属 P9-2
requiredSlots:
  - key: product_asset
    label: 产品素材
  - key: hook
    label: 开场钩子
optionalSlots:
  - key: reference_style
    label: 参考风格
outputContract:
  deliverables:
    - video_mp4
  resolution: 1080x1920
  subtitle: required
policy:
  copyright:
    noReferenceReplication: true
    notes: 禁止复刻参考素材画面与音乐
  brandPresence:
    product_logo_visible: true
  humanReviewRequired: true
`

function writeTemplate(packId: string, fileName: string, content: string, baseDir: string): void {
  const dir = path.join(baseDir, packId, "templates")
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, fileName), content, "utf8")
}

describe("template-pack-loader（M2-A 模板包加载器）", () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-m2a-templates-"))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    clearTemplatePackCache()
  })

  describe("合法 YAML 加载", () => {
    it("最小合法模板解析通过，channels 缺省兜底为空数组", () => {
      writeTemplate("foreign-trade", "a.yaml", MINIMAL_VALID, tmpDir)

      const files = loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })

      expect(files).toHaveLength(1)
      expect(files[0].code).toBe("ft-product-hero-01")
      expect(files[0].category).toBe("product_shot")
      expect(files[0].channels).toEqual([])
    })

    it("完整模板（渠道/时长/封面占位/可选槽位）解析通过且字段类型正确", () => {
      writeTemplate("foreign-trade", "full.yaml", FULL_VALID, tmpDir)

      const files = loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })

      expect(files[0].durationSec).toBe(30)
      expect(files[0].channels).toEqual(["linkedin", "alibaba"])
      expect(files[0].cover).toEqual({
        source: "placeholder",
        note: "MVP 占位封面，真实封面 AI 生成属 P9-2",
      })
      expect(files[0].optionalSlots).toEqual([
        { key: "reference_style", label: "参考风格" },
      ])
    })
  })

  describe("非法拒绝（YAML→JSON 校验）", () => {
    it("合同缺 policy 的模板拒绝，错误消息含文件名", () => {
      const broken = MINIMAL_VALID.replace(/policy:[\s\S]*$/, "")
      writeTemplate("foreign-trade", "broken.yaml", broken, tmpDir)

      expect(() => loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })).toThrow(
        TemplatePackError,
      )
      expect(() => loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })).toThrow(/broken\.yaml/)
    })

    it("槽位 key 不在九字段集合拒绝（禁止自由文本 Prompt 槽位入库）", () => {
      const broken = MINIMAL_VALID.replace("key: product_asset", "key: free_text_prompt")
      writeTemplate("foreign-trade", "bad-slot.yaml", broken, tmpDir)

      expect(() => loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })).toThrow(/bad-slot\.yaml/)
    })

    it("cover 占位缺 note 拒绝（占位必须标注来源）", () => {
      const broken = FULL_VALID.replace("  note: MVP 占位封面，真实封面 AI 生成属 P9-2\n", "")
      writeTemplate("foreign-trade", "no-note.yaml", broken, tmpDir)

      expect(() => loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })).toThrow(/no-note\.yaml/)
    })

    it("YAML 语法错误包装为 TemplatePackError（不裸抛）", () => {
      writeTemplate("foreign-trade", "syntax.yaml", "a: [unclosed", tmpDir)

      expect(() => loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })).toThrow(
        TemplatePackError,
      )
    })

    it("templates 目录不存在抛 TemplatePackError（pack 未安装语义）", () => {
      fs.mkdirSync(path.join(tmpDir, "foreign-trade"), { recursive: true })

      expect(() => loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })).toThrow(
        TemplatePackError,
      )
    })

    it("packId 含路径穿越字符直接拒绝（对齐 scenario-pack-loader 安全校验）", () => {
      expect(() => loadTemplatePackFiles("../evil", { baseDir: tmpDir })).toThrow(/packId/)
    })
  })

  describe("进程级缓存", () => {
    it("同一 packId 二次调用命中缓存：删除磁盘文件后仍可读取（零 I/O）", () => {
      writeTemplate("foreign-trade", "a.yaml", MINIMAL_VALID, tmpDir)

      const first = loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })
      fs.rmSync(tmpDir, { recursive: true, force: true })
      const second = loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })

      expect(second).toBe(first)
      expect(second).toHaveLength(1)
    })

    it("不同 baseDir 缓存隔离", () => {
      writeTemplate("foreign-trade", "a.yaml", MINIMAL_VALID, tmpDir)

      const first = loadTemplatePackFiles("foreign-trade", { baseDir: tmpDir })
      const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-m2a-other-"))
      try {
        writeTemplate("foreign-trade", "a.yaml", FULL_VALID, otherDir)
        const fromOther = loadTemplatePackFiles("foreign-trade", { baseDir: otherDir })

        expect(fromOther).not.toBe(first)
        expect(fromOther[0].code).toBe("ft-inquiry-hook-01")
      } finally {
        fs.rmSync(otherDir, { recursive: true, force: true })
      }
    })
  })

  describe("loadPackManifest（行业包 manifest 元数据，种子/浏览页 pack 供数）", () => {
    it("解析真实仓库 manifest（foreign-trade）：packId/name/industry", () => {
      const manifest = loadPackManifest("foreign-trade")

      expect(manifest.packId).toBe("foreign-trade")
      expect(manifest.name).toBe("外贸行业包")
      expect(manifest.industry).toBe("foreign-trade")
      expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(manifest.description).toBeTruthy()
    })

    it("解析真实仓库 manifest（ecommerce-performance）：仅模板资产包", () => {
      const manifest = loadPackManifest("ecommerce-performance")

      expect(manifest.packId).toBe("ecommerce-performance")
      expect(manifest.name).toBe("电商效能行业包")
      expect(manifest.industry).toBe("ecommerce")
    })

    it("manifest 文件不存在抛 TemplatePackError（pack 未安装语义）", () => {
      fs.mkdirSync(path.join(tmpDir, "some-pack"), { recursive: true })

      expect(() => loadPackManifest("some-pack", { baseDir: tmpDir })).toThrow(TemplatePackError)
      expect(() => loadPackManifest("some-pack", { baseDir: tmpDir })).toThrow(/manifest/)
    })

    it("manifest 缺必需字段（packId）校验拒绝", () => {
      fs.mkdirSync(path.join(tmpDir, "bad-pack"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpDir, "bad-pack", "manifest.yaml"),
        "name: 无主键包\nversion: 1.0.0\nindustry: demo\n",
        "utf8",
      )

      expect(() => loadPackManifest("bad-pack", { baseDir: tmpDir })).toThrow(/packId/)
    })

    it("packId 含路径穿越字符直接拒绝", () => {
      expect(() => loadPackManifest("../evil", { baseDir: tmpDir })).toThrow(/packId/)
    })

    it("进程级缓存：二次读取返回同一引用，clearTemplatePackCache 一并清空", () => {
      const first = loadPackManifest("foreign-trade")
      const second = loadPackManifest("foreign-trade")

      expect(second).toBe(first)

      clearTemplatePackCache()
      const third = loadPackManifest("foreign-trade")

      expect(third).not.toBe(first)
    })
  })
})
