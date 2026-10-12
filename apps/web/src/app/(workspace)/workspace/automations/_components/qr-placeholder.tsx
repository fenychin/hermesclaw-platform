/**
 * QRPlaceholder — 真实可扫码的二维码 SVG（v3.00.20.02-beta）
 *
 * —— 基于 qrcode-generator（上游成熟库，零依赖）生成真实 QR 矩阵，手机 App 可正常识别
 * —— 渲染要点（扫码成功率关键）：
 *    1. 四周留 4 模块静区（quiet zone），QR 规范要求，缺失会导致扫码失败
 *    2. shapeRendering="crispEdges" 关闭抗锯齿，避免模块边缘模糊
 *    3. 白底黑点固定对比度（--qr-surface / --qr-module design token）
 * —— 对外接口不变（payload + size），调用方无需感知
 */
import { useMemo } from "react";
import qrcode from "qrcode-generator";

/** QR 规范要求的静区宽度（模块数） */
const QUIET_ZONE_MODULES = 4;

export function QRPlaceholder({ payload, size = 200 }: { payload: string; size?: number }) {
  const { moduleCount, isDark } = useMemo(() => {
    // typeNumber 0 = 自动按内容长度选版本；纠错级别 M（15%），兼顾容错与密度
    const qr = qrcode(0, "M");
    qr.addData(payload, "Byte");
    qr.make();
    return {
      moduleCount: qr.getModuleCount(),
      isDark: (row: number, col: number) => qr.isDark(row, col),
    };
  }, [payload]);

  // 总模块数 = 数据区 + 两侧静区
  const totalModules = moduleCount + QUIET_ZONE_MODULES * 2;
  const cellSize = size / totalModules;
  const offset = QUIET_ZONE_MODULES * cellSize;

  // 深色模块坐标一次性算好（避免渲染期重复回调）
  const darkCells = useMemo(() => {
    const cells: Array<{ x: number; y: number }> = [];
    for (let row = 0; row < moduleCount; row++) {
      for (let col = 0; col < moduleCount; col++) {
        if (isDark(row, col)) {
          cells.push({ x: offset + col * cellSize, y: offset + row * cellSize });
        }
      }
    }
    return cells;
  }, [moduleCount, isDark, offset, cellSize]);

  return (
    <svg
      role="img"
      aria-label="授权二维码"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      style={{ display: "block" }}
    >
      {/* 白底（含静区）——design token，禁止硬编码 */}
      <rect width={size} height={size} fill="var(--qr-surface)" />
      {darkCells.map((c, i) => (
        <rect
          key={i}
          x={c.x}
          y={c.y}
          width={cellSize + 0.02}
          height={cellSize + 0.02}
          fill="var(--qr-module)"
        />
      ))}
    </svg>
  );
}
