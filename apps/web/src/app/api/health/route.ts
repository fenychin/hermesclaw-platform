import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { ADAPTER_CONFIG } from '@/lib/server/config/adapter-config'

/**
 * GET /api/health
 *
 * P2-7：不再公开暴露 Mock 模式状态。
 * - 未认证请求仅返回基础 status/version/timestamp
 * - ADMIN/OWNER 可查看 adapters.mode（含 mock/live 状态）
 */
export async function GET(request: Request) {
  const basic = {
    status: 'ok',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
  }

  try {
    const session = await auth()
    const isAdmin = session?.user?.role === 'ADMIN' || session?.user?.role === 'OWNER'

    if (!isAdmin) {
      return NextResponse.json(basic)
    }

    // 仅 ADMIN/OWNER 可查看 adapter 模式
    return NextResponse.json({
      ...basic,
      adapters: {
        hermes: { version: ADAPTER_CONFIG.hermes.version, mode: ADAPTER_CONFIG.hermes.useMock ? 'mock' : 'live' },
        openclaw: { version: ADAPTER_CONFIG.openclaw.version, mode: ADAPTER_CONFIG.openclaw.useMock ? 'mock' : 'live' },
      },
    })
  } catch {
    // auth() 失败时回退到基础响应
    return NextResponse.json(basic)
  }
}
