/**
 * noVNC RFB 模块类型声明
 *
 * @novnc/novnc 包不提供 TypeScript 类型声明，此处声明最小类型供动态 import 使用。
 * VncBrowserPanel 组件内部定义了完整的 RFBInstance / RFBConstructor 类型，
 * 此处仅声明模块形状以通过 TypeScript 编译。
 *
 * 注意：@novnc/novnc 的 package.json exports 字段只暴露主入口（core/rfb.js），
 * 所以必须用裸包名 import("@novnc/novnc") 导入，不能用子路径。
 */

declare module "@novnc/novnc" {
  export interface RFB {
    disconnect(): void;
    sendCredentials(creds: { password: string }): void;
    sendKey(keysym: number, code: number, down?: boolean): void;
    focus(): void;
    blur(): void;
    get_capabilities(): { power?: boolean };
    scaleViewport: boolean;
    resizeSession: boolean;
    showDotCursor: boolean;
    touchKeyboard: boolean;
    set_scaleViewport(v: boolean): void;
    set_resizeSession(v: boolean): void;
    set_showDotCursor(v: boolean): void;
    set_touchKeyboard(v: boolean): void;
    addEventListener(event: string, handler: (e: { detail: unknown }) => void): void;
    removeEventListener(event: string, handler: (e: { detail: unknown }) => void): void;
  }

  interface RFBConstructor {
    new (
      target: HTMLElement,
      url: string,
      options?: {
        shared?: boolean;
        credentials?: { password: string };
        repeaterID?: string;
        wsProtocols?: string[];
      },
    ): RFB;
  }

  const RFB: RFBConstructor;
  export default RFB;
}
