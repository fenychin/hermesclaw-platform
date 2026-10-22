/**
 * 通用业务（Foreign Trade）领域类型
 * —— 对应 PRD 10.1 通用业务入口 / 10.3 动态大盘，覆盖需求、情报、方案
 */

export type InquiryPriority = 'high' | 'mid' | 'low'
export type IntelligenceType = 'currency' | 'tariff' | 'competitor' | 'market' | 'logistics'
export type ImpactLevel = 'high' | 'mid' | 'low'

export interface Inquiry {
  id: string
  fromCountry: string
  countryFlag: string
  companyName: string
  summary: string
  priority: InquiryPriority
  channel: string
  receivedAt: string
  replied: boolean
}

export interface Quotation {
  id: string
  projectId: string
  version: number
  totalAmount: string
  currency: string
  status: 'draft' | 'sent' | 'accepted' | 'rejected'
  createdAt: string
}
