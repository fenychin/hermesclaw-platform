/**
 * 语言 Cookie 写入（客户端统一入口）
 * —— 偏好设置页与账号菜单共用，保证双入口写同一份 lang cookie；
 *    服务端 i18n/request.ts 读取该 cookie 决定渲染语言。
 * —— 抽为模块级函数而非组件内联，规避 React Compiler 对渲染期副作用
 *    （react-hooks/immutability）的限制。
 */
export function setLangCookie(lang: string) {
  document.cookie = `lang=${lang};path=/;max-age=31536000`;
}
