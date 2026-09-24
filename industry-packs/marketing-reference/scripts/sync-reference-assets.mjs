#!/usr/bin/env node
/**
 * marketing-reference 参考素材库同步脚本
 *
 * 用途：抓取 https://higgsfield.ai/marketing-studio 页面全部图像 / 视频参考模板，
 *       落盘为本地素材库，供 /growth/templates 参考封面展示与后续逐一替换。
 *
 * 产出：
 *   1. industry-packs/marketing-reference/assets/{hero,presets,styles}/...  素材正本
 *   2. assets/manifest.json                                               结构化清单（含 sha256 / 尺寸 / 源地址 / 模板映射）
 *   3. apps/web/public/marketing-reference/                                供 Next.js 静态服务与下载（镜像正本）
 *
 * 用法：
 *   node industry-packs/marketing-reference/scripts/sync-reference-assets.mjs
 *   可选：--no-public（不同步 public）、--force（忽略本地缓存强制重下）
 *
 * 幂等性：按 URL + 本地字节数判断跳过；manifest 每次重写。
 * 内容合规：素材仅作内部参考占位（manifest 标注 sourceUrl），正式商用需逐一替换为自产素材。
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PAGE_URL = "https://higgsfield.ai/marketing-studio";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CONCURRENCY = 6;
const RETRIES = 3;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packRoot = path.resolve(scriptDir, "..");
const assetsDir = path.join(packRoot, "assets");
const publicDir = path.resolve(packRoot, "..", "..", "apps", "web", "public", "marketing-reference");

const args = process.argv.slice(2);
const noPublic = args.includes("--no-public");
const force = args.includes("--force");

// ─── 工具 ────────────────────────────────────────────────────────────

async function fetchWithRetry(url, init) {
  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (error) {
      lastError = error;
      if (attempt < RETRIES) await new Promise((r) => setTimeout(r, attempt * 1500));
    }
  }
  throw new Error(`下载失败（${RETRIES} 次重试后）：${url} → ${String(lastError)}`);
}

function sniffExt(bytes, url) {
  const head = Buffer.from(bytes.slice(0, 16));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return "png";
  if (head.subarray(0, 4).toString("ascii") === "RIFF" && head.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  if (head.subarray(4, 8).toString("ascii") === "ftyp") return "mp4";
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "webm";
  if (/\.webp(\?|$)/i.test(url)) return "webp";
  if (/\.mp4(\?|$)/i.test(url)) return "mp4";
  return "bin";
}

function slugify(name, fallback) {
  const slug = String(name)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || fallback;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

// ─── 页面解析 ─────────────────────────────────────────────────────────

/**
 * hero 轮播：同名 banner 的海报 + 视频合并为一条。
 * HTML 中同一文件可能以绝对 URL（static.higgsfield.ai/public/...）或相对路径两种形态出现，
 * 收集全部候选（绝对 URL 优先），下载时按序尝试直至成功。
 */
function parseHeroBanners(html) {
  const banners = new Map();
  for (const m of html.matchAll(/\/marketing-studio\/hero-banners\/([A-Za-z0-9_-]+)\.(webp|mp4)/gi)) {
    const name = m[1];
    const isWebp = m[2].toLowerCase() === "webp";
    // 向前回看：若紧邻处有完整的 scheme://host/path 前缀（如 static.higgsfield.ai/public），拼成绝对 URL
    const before = html.slice(Math.max(0, m.index - 160), m.index);
    const prefix = before.match(/https?:\/\/[a-z0-9.-]+(?:\/[a-z0-9_.-]+)*$/i)?.[0];
    const url = prefix ? `${prefix}${m[0]}` : `https://higgsfield.ai${m[0]}`;
    if (!banners.has(name)) banners.set(name, { image: [], video: [] });
    const list = isWebp ? banners.get(name).image : banners.get(name).video;
    if (!list.includes(url)) {
      if (prefix) list.unshift(url); // 绝对 URL 优先
      else list.push(url);
    }
  }
  return [...banners].map(([name, pair]) => ({
    group: "hero",
    category: null,
    categorySlug: null,
    name,
    image: pair.image[0] ?? null,
    video: pair.video[0] ?? null,
    heroCandidates: pair,
  }));
}

/**
 * RSC flight payload 解析。页面 SSR 变体不稳定（部分请求缺 featured 网格），
 * 因此解析只认 RSC 数据结构，主流程多抓合并：
 *   1. coverRefs：$R[N]={url,width,height[,type:"video"][,poster_url]}
 *   2. featured：{id,type,name,cover_image:$R[N]}  ← 首页精选模板卡（含视频）
 *   3. styles：  fixed_params:{type} 分节内 {id,name,cover_image:$R[N]}  ← 全量样式目录
 */
const CATEGORY_DISPLAY = {
  product_shots: "Product shot",
  product_shots_people: "Product shot",
  hypermotion: "Product motion",
  "2d_motion": "Product motion",
  mixed_media: "Product motion",
  saas_motion: "Product motion",
  ugc: "UGC video",
  ads: "Ad",
  poster: "Poster",
  marketplace: "Marketplace",
};

function parseRsc(html) {
  const coverRefs = new Map();
  for (const m of html.matchAll(/\$R\[(\d+)\]=(\{url:"[^"]*"[^}]*\})/g)) {
    const body = m[2];
    const url = body.match(/url:"([^"]+)"/)?.[1];
    if (!url) continue;
    coverRefs.set(m[1], {
      url,
      width: Number(body.match(/width:(\d+)/)?.[1] ?? 0) || null,
      height: Number(body.match(/height:(\d+)/)?.[1] ?? 0) || null,
      isVideo: /type:"video"/.test(body) || /\.mp4(\?|$)/i.test(url),
      poster: body.match(/poster_url:"([^"]+)"/)?.[1] ?? null,
    });
  }

  const toCover = (ref) =>
    ref
      ? {
          image: ref.isVideo ? ref.poster : ref.url,
          video: ref.isVideo ? ref.url : null,
          width: ref.width,
          height: ref.height,
        }
      : { image: null, video: null, width: null, height: null };

  // featured 精选模板卡（带 inline type）
  const featured = [];
  const featuredRe = /\{id:"([0-9a-f-]{36})",type:"([a-z_0-9]+)",name:"([^"]+)",cover_image:\$R\[(\d+)\]/g;
  let m;
  while ((m = featuredRe.exec(html))) {
    featured.push({
      group: "presets",
      key: m[1],
      category: CATEGORY_DISPLAY[m[2]] ?? m[2],
      categorySlug: m[2],
      name: m[3],
      ...toCover(coverRefs.get(m[4])),
    });
  }

  // styles 全量目录（fixed_params 分节）
  const sections = [...html.matchAll(/fixed_params:\$R\[\d+\]=\{type:"([a-z_0-9]+)"/g)].map((s) => ({
    type: s[1],
    start: s.index,
  }));
  const styles = [];
  sections.forEach((sec, i) => {
    const end = i + 1 < sections.length ? sections[i + 1].start : html.length;
    const segment = html.slice(sec.start, end);
    for (const s of segment.matchAll(/\{id:"([0-9a-f-]{36})",name:"([^"]+)",cover_image:\$R\[(\d+)\]/g)) {
      styles.push({
        group: "styles",
        key: `${sec.type}:${s[1]}`,
        category: CATEGORY_DISPLAY[sec.type] ?? sec.type,
        categorySlug: sec.type,
        name: s[2],
        ...toCover(coverRefs.get(s[3])),
      });
    }
  });

  return { featured, styles };
}

// ─── 下载与清单 ───────────────────────────────────────────────────────

/** 12 条种子模板 ↔ 页面卡片标题映射（cover 替换用） */
const TEMPLATE_CODE_BY_CARD_TITLE = {
  "Ice Cube Hover": "mr-ps-hover-hero",
  "Brushed Tin": "mr-ps-metal-texture",
  "Green Tea Macro": "mr-vm-macro-orbit",
  "Chilled Can": "mr-ps-chilled-drink",
  "Emerald Pajamas": "mr-ps-fabric-detail",
  "Linen Lid Lift": "mr-ps-lid-lift",
  "Fisheye Jelly Balloon": "mr-vm-fisheye-pop",
  "Golden Dew": "mr-ps-dew-macro",
  "Sky High Chili": "mr-ps-ingredient-hero",
  "How-To": "mr-ugc-howto",
  "Monospace Callouts": "mr-vm-kinetic-caption",
  "Blue Sky Cap": "mr-ps-flatlay-stack",
};

async function downloadEntry(entry, usedNames) {
  const urls =
    entry.group === "hero"
      ? [...(entry.heroCandidates?.image ?? []), ...(entry.heroCandidates?.video ?? [])]
      : [entry.image, entry.video].filter(Boolean);
  if (urls.length === 0) return null;

  const baseName = slugify(entry.name, entry.group);
  let fileName = baseName;
  if (usedNames.has(`${entry.group}/${entry.categorySlug}/${baseName}`)) {
    fileName = `${baseName}-${String(entry.key ?? "").slice(0, 8)}`;
  }
  usedNames.add(`${entry.group}/${entry.categorySlug}/${baseName}`);

  const relDir = path.join(entry.group, entry.categorySlug ?? "_");
  const absDir = path.join(assetsDir, relDir);

  const result = {
    group: entry.group,
    category: entry.category ?? null,
    name: entry.name,
    templateCode: TEMPLATE_CODE_BY_CARD_TITLE[entry.name] ?? null,
    styleId: entry.key?.includes(":") ? entry.key.split(":")[1] : entry.key,
    width: entry.width ?? null,
    height: entry.height ?? null,
    file: null,
    videoFile: null,
  };

  if (entry.group === "hero") {
    const tryDownload = async (urls, label) => {
      let lastError;
      for (const url of urls) {
        try {
          return await downloadFile(url, absDir, fileName, label);
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError ?? new Error(`无候选 URL：${label}`);
    };
    const candidates = entry.heroCandidates ?? { image: entry.image ? [entry.image] : [], video: entry.video ? [entry.video] : [] };
    // file 必须是图片（前端 <img> 封面），视频单列 videoFile
    result.videoFile = candidates.video.length
      ? await tryDownload(candidates.video, `${entry.group}/${entry.name}/video`)
      : null;
    result.file = candidates.image.length
      ? await tryDownload(candidates.image, `${entry.group}/${entry.name}/image`)
      : result.videoFile;
    result.sourceUrls = [...candidates.image, ...candidates.video];
    return result;
  }

  if (entry.image) {
    result.file = await downloadFile(entry.image, absDir, fileName, `${entry.group}/${entry.name}/image`);
  }
  if (entry.video) {
    result.videoFile = await downloadFile(entry.video, absDir, fileName, `${entry.group}/${entry.name}/video`);
    if (!result.file) result.file = result.videoFile;
  }
  result.sourceUrl = entry.video ?? entry.image;
  return result;
}

async function downloadFile(url, absDir, baseName, logLabel) {
  const res = await fetchWithRetry(url, { headers: { "User-Agent": UA, Referer: PAGE_URL } });
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = sniffExt(buf, url);
  fs.mkdirSync(absDir, { recursive: true });

  // 幂等：同目录同名不同扩展的旧文件先清理，避免 jpg/webp 并存双份（仅图片族内部对账，防误删视频/封面配对）
  const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "avif"]);
  const VIDEO_EXTS = new Set(["mp4", "webm"]);
  const sameFamily = (a, b) =>
    (IMAGE_EXTS.has(a) && IMAGE_EXTS.has(b)) || (VIDEO_EXTS.has(a) && VIDEO_EXTS.has(b));
  for (const old of fs.readdirSync(absDir)) {
    const oldExt = old.split(".").pop()?.toLowerCase() ?? "";
    if (old.startsWith(`${baseName}.`) && old !== `${baseName}.${ext}` && sameFamily(oldExt, ext)) {
      fs.rmSync(path.join(absDir, old));
    }
  }

  const fileName = `${baseName}.${ext}`;
  const absPath = path.join(absDir, fileName);
  const expectedBytes = Number(res.headers.get("content-length") ?? 0);
  if (!force && fs.existsSync(absPath) && fs.statSync(absPath).size === buf.length) {
    // 已存在且字节一致，跳过写盘（仍需返回路径）
  } else {
    fs.writeFileSync(absPath, buf);
  }
  if (expectedBytes && buf.length !== expectedBytes) {
    console.warn(`⚠ ${logLabel}: 字节数与 content-length 不一致（${buf.length}/${expectedBytes}）`);
  }
  return path.relative(assetsDir, absPath).split(path.sep).join("/");
}

function sha256Of(absPath) {
  return createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

function syncToPublic() {
  fs.rmSync(publicDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(publicDir), { recursive: true });
  fs.cpSync(assetsDir, publicDir, { recursive: true });
}

// ─── 主流程 ───────────────────────────────────────────────────────────

async function main() {
  // 多抓合并：页面 SSR 变体不稳定（部分响应缺 featured 网格 / 样式节），
  // 最多抓 6 次，按 key 合并，视频条目优先，凑齐 featured ≥ 20 即止
  const featuredMap = new Map();
  const stylesMap = new Map();
  const heroMap = new Map();
  let lastHtml = "";

  for (let attempt = 1; attempt <= 6; attempt++) {
    console.log(`▶ 抓取页面（第 ${attempt} 次）：${PAGE_URL}`);
    lastHtml = await (await fetchWithRetry(PAGE_URL, { headers: { "User-Agent": UA } })).text();
    fs.writeFileSync(path.join(packRoot, ".page-snapshot.html"), lastHtml, "utf8");

    const { featured, styles } = parseRsc(lastHtml);
    for (const hero of parseHeroBanners(lastHtml)) heroMap.set(hero.name, hero);
    for (const item of featured) {
      const prev = featuredMap.get(item.key);
      if (!prev || (!prev.video && item.video)) featuredMap.set(item.key, item);
    }
    for (const item of styles) {
      const prev = stylesMap.get(item.key);
      if (!prev || (!prev.video && item.video)) stylesMap.set(item.key, item);
    }
    console.log(`  本轮 featured=${featured.length} styles=${styles.length}；累计 featured=${featuredMap.size} styles=${stylesMap.size}`);
    if (featuredMap.size >= 20 && stylesMap.size >= 150) break;
    await new Promise((r) => setTimeout(r, 2000));
  }

  const all = [...featuredMap.values(), ...stylesMap.values(), ...heroMap.values()];
  console.log(`▶ 合并后待下载：${all.length} 条`);
  const usedNames = new Set();

  let done = 0;
  const failed = [];
  const items = (
    await mapLimit(all, CONCURRENCY, async (entry) => {
      try {
        const result = await downloadEntry(entry, usedNames);
        done++;
        if (done % 25 === 0) console.log(`  … ${done}/${all.length}`);
        return result;
      } catch (error) {
        failed.push(`${entry.group}/${entry.name}: ${String(error)}`);
        return null;
      }
    })
  ).filter(Boolean);

  // 补齐字节数与 sha256
  for (const item of items) {
    for (const key of ["file", "videoFile"]) {
      const rel = item[key];
      if (!rel) continue;
      const abs = path.join(assetsDir, rel);
      item[`${key}Bytes`] = fs.statSync(abs).size;
      item[`${key}Sha256`] = sha256Of(abs);
    }
    item.bytes = item.fileBytes ?? null;
    item.sha256 = item.fileSha256 ?? null;
  }

  // 合并旧 manifest 的 templateCodes（模板转化映射在重抓后不丢失）
  const prevCodes = new Map(); // file|videoFile → [codes]
  try {
    const prev = JSON.parse(fs.readFileSync(path.join(assetsDir, "manifest.json"), "utf8"));
    for (const item of prev.items ?? []) {
      const codes = item.templateCodes ?? [];
      if (item.file && codes.length) prevCodes.set(item.file, codes);
      if (item.videoFile && codes.length && !prevCodes.has(item.videoFile))
        prevCodes.set(item.videoFile, codes);
    }
  } catch {
    // 首次运行无旧 manifest
  }

  const manifest = {
    $schema: "marketing-reference-assets/1.0",
    generatedAt: new Date().toISOString(),
    source: PAGE_URL,
    compliance: {
      note: "全部素材为 higgsfield.ai 页面公开参考模板，仅作内部参考占位与结构学习；正式商用前必须逐一替换为自产素材（见 manifest.yaml 内容合规说明）。",
    },
    counts: {
      total: items.length,
      byGroup: items.reduce((acc, i) => ((acc[i.group] = (acc[i.group] ?? 0) + 1), acc), {}),
      withVideo: items.filter((i) => i.videoFile).length,
      mappedTemplateCodes: items.filter((i) => i.templateCode).length,
      failedDownloads: failed.length,
    },
    items: items
      .map((item) => {
        const codes = prevCodes.get(item.file) ?? [];
        return { ...item, ...(codes.length ? { templateCodes: codes, templateCode: codes[0] } : {}) };
      })
      .sort((a, b) => a.group.localeCompare(b.group) || String(a.category).localeCompare(String(b.category)) || a.name.localeCompare(b.name)),
  };
  fs.writeFileSync(path.join(assetsDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  if (!noPublic) {
    syncToPublic();
    console.log(`▶ 已同步至 ${path.relative(packRoot, publicDir)}`);
  }

  console.log(
    `✔ 完成：${items.length} 条（视频 ${manifest.counts.withVideo}，模板映射 ${manifest.counts.mappedTemplateCodes}）` +
      (failed.length ? `；失败 ${failed.length} 条：\n  - ${failed.join("\n  - ")}` : ""),
  );
}

main().catch((error) => {
  console.error("✖ 同步失败：", error);
  process.exit(1);
});
