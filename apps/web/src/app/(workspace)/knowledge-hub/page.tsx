import KnowledgeHubPageClient from "./page-client";

/**
 * /knowledge-hub —— 知识证据中心（KB-2）
 *
 * 展示企业知识如何被解析、授权、引用、评估并转化为可追责的 AI 行动。
 * 数据全部经 ORRIX Gateway API（/api/knowledge/*）只读获取，不直连向量库/OCR/对象存储/连接器。
 */
export default function KnowledgeHubPage() {
  return <KnowledgeHubPageClient />;
}
