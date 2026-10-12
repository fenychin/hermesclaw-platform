/**
 * 文件文本提取工具
 * —— 服务端统一入口，从上传文件 Buffer 中提取可读文本，供 LLM 分析使用。
 *
 * 支持格式：PDF / DOCX / XLSX / XLS / CSV / TSV / 纯文本
 * 不支持：图片（由图像识别插件层 vision-recognition-service 处理）、压缩包
 */

import { logger } from "@/lib/logger";

/** 文本提取结果 */
export interface ExtractResult {
  /** 提取成功 */
  ok: boolean;
  /** 提取的文本内容（成功时） */
  content?: string;
  /** 错误或说明信息 */
  note?: string;
}

/** 提取的最大字符数（避免超大文件撑爆上下文） */
const MAX_CHARS = 12000;

/**
 * 从文件 Buffer 中提取文本
 * @param buffer   文件二进制内容
 * @param mimeType MIME 类型（如 application/pdf）
 * @param fileName 文件名（用于判断扩展名）
 */
export async function extractFileText(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
): Promise<ExtractResult> {
  const ext = fileName.toLowerCase().slice(fileName.lastIndexOf("."));

  // 图片短路：二进制按 UTF-8 解码会产生乱码污染 LLM 上下文。
  // 图片统一由 vision-recognition-service（OCR/Vision 插件层）处理。
  if (
    mimeType.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"].includes(ext)
  ) {
    return {
      ok: false,
      note: "图片内容请通过图像识别插件提取，本函数不处理图片。",
    };
  }

  try {
    // PDF
    if (mimeType === "application/pdf" || ext === ".pdf") {
      return await extractPdf(buffer);
    }

    // DOCX
    if (
      mimeType ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      ext === ".docx"
    ) {
      return await extractDocx(buffer);
    }

    // XLSX（S-C3 修复：xlsx@0.18.5 存在原型污染 CVE-2023-30533 / ReDoS CVE-2024-22363，
    // 迁移到活跃维护且无此 CVE 的 exceljs；旧版 .xls（BIFF 二进制）不在支持范围）
    if (
      mimeType ===
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
      ext === ".xlsx"
    ) {
      return await extractSpreadsheet(buffer);
    }

    // 旧版 .xls（BIFF 二进制）：exceljs 不支持解析，明确告知用户转换格式
    if (mimeType === "application/vnd.ms-excel" || ext === ".xls") {
      return {
        ok: false,
        note: "暂不支持旧版 .xls 格式，请将文件另存为 .xlsx 后重新上传。",
      };
    }

    // CSV / TSV：解析-再序列化对文本无增益，直接按纯文本读取
    if (mimeType === "text/csv" || ext === ".csv" || ext === ".tsv") {
      return extractPlainText(buffer);
    }

    // 纯文本 / JSON / XML / Markdown 等
    if (
      mimeType.startsWith("text/") ||
      mimeType === "application/json" ||
      [".txt", ".md", ".json", ".xml", ".html", ".htm", ".log", ".yaml", ".yml"].includes(ext)
    ) {
      return extractPlainText(buffer);
    }

    // 未知 MIME type / 其他二进制 → fallback 尝试纯文本提取
    // 根因：浏览器对 .md/.txt 等文件可能发送 application/octet-stream
    const textFallback = extractPlainText(buffer);
    if (textFallback.ok) {
      return textFallback;
    }

    return {
      ok: false,
      note: `此文件类型 (${mimeType || ext}) 暂不支持文本提取，仅能作为附件引用。`,
    };
  } catch (err) {
    logger.warn("extractFileText: 提取失败", {
      fileName,
      mimeType,
      error: err instanceof Error ? err.message : "未知错误",
    });
    return {
      ok: false,
      note: `文本提取失败: ${err instanceof Error ? err.message : "未知错误"}`,
    };
  }
}

/** PDF 文本提取 */
async function extractPdf(buffer: Buffer): Promise<ExtractResult> {
  // pdf-parse v2 API: new PDFParse({ data }) → load() → getText()
  const { PDFParse } = await import("pdf-parse");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parser = new (PDFParse as any)({ data: buffer });
  await parser.load();
  const textResult: { text?: string } = await parser.getText();
  const raw = textResult?.text ?? "";
  const text = truncate(raw, MAX_CHARS);
  if (!text.trim()) {
    return { ok: false, note: "PDF 未包含可提取文本（可能是扫描图片型 PDF）" };
  }
  return { ok: true, content: text };
}

/** DOCX 文本提取 */
async function extractDocx(buffer: Buffer): Promise<ExtractResult> {
  const mammoth = await import("mammoth");
  const result = await mammoth.extractRawText({ buffer });
  const text = truncate(result.value, MAX_CHARS);
  if (!text.trim()) {
    return { ok: false, note: "DOCX 文档内容为空" };
  }
  // 附上 mammoth 的警告信息
  const warnings = result.messages
    .filter((m) => m.type === "warning")
    .map((m) => m.message)
    .join("; ");
  return {
    ok: true,
    content: text,
    note: warnings ? `DOCX 解析警告: ${warnings}` : undefined,
  };
}

/** 单元格值扁平化为文本（兼容富文本 / 公式结果 / 超链接等 exceljs CellValue 形态） */
function flattenCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      // 富文本：[{ text }, ...]
      return obj.richText
        .map((seg) => String((seg as { text?: unknown })?.text ?? ""))
        .join("");
    }
    if ("text" in obj) return flattenCellValue(obj.text);
    if ("result" in obj) return flattenCellValue(obj.result); // 公式缓存结果
    if ("error" in obj) return ""; // 公式错误单元格留空
  }
  return String(value);
}

/** 电子表格文本提取（XLSX，基于 exceljs —— S-C3 修复替换 xlsx） */
async function extractSpreadsheet(buffer: Buffer): Promise<ExtractResult> {
  const ExcelJS = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  // exceljs 的类型声明将全局 Buffer 增强为 extends ArrayBuffer，与 Node Buffer 泛型
  // 不兼容（TS2345）；此处仅为编译期转换，运行时仍传入 Node Buffer（exceljs 实际接受）。
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const sheetNames: string[] = workbook.worksheets.map((ws) => ws?.name ?? "");
  const parts: string[] = [];
  const MAX_SHEETS = 3; // 最多处理 3 个工作表

  for (const sheet of workbook.worksheets.slice(0, MAX_SHEETS)) {
    if (!sheet) continue;
    const lines: string[] = [];
    sheet.eachRow((row) => {
      // row.values 为 1-based 稀疏数组，index 0 是占位 null
      const cells = ((row.values as unknown[]) ?? []).slice(1);
      const line = cells
        .map(flattenCellValue)
        .join(",")
        .replace(/,+$/, "");
      if (line.trim()) lines.push(line);
    });
    const csvText = lines.join("\n");
    if (csvText.trim()) {
      if (sheetNames.length > 1) {
        parts.push(`--- 工作表: ${sheet.name} ---\n${csvText}`);
      } else {
        parts.push(csvText);
      }
    }
  }

  if (parts.length === 0) {
    return { ok: false, note: "电子表格无有效数据" };
  }

  const fullText = parts.join("\n\n");
  const text = truncate(fullText, MAX_CHARS);

  const skipped =
    sheetNames.length > MAX_SHEETS
      ? `（共 ${sheetNames.length} 个工作表，仅展示前 ${MAX_SHEETS} 个）`
      : "";

  return { ok: true, content: text, note: skipped || undefined };
}

/** 纯文本直接读取 */
function extractPlainText(buffer: Buffer): ExtractResult {
  const text = truncate(buffer.toString("utf-8"), MAX_CHARS);
  if (!text.trim()) {
    return { ok: false, note: "文件内容为空" };
  }
  return { ok: true, content: text };
}

/** 截断到 maxChars */
function truncate(text: string, maxChars: number): string {
  return text.length > maxChars
    ? text.slice(0, maxChars) + `\n…(内容已截断，原始长度 ${text.length} 字符)`
    : text;
}
