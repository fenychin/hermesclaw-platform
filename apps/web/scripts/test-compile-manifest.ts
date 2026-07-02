import dotenv from 'dotenv'
import path from 'path'
dotenv.config({ path: path.resolve(__dirname, '../../../.env') })

import { compilePackManifest } from '../src/app/api/industry-packs/route'

async function main() {
  try {
    console.log('开始编译 foreign-trade manifest...')
    const manifest = compilePackManifest('foreign-trade')
    console.log('编译成功！')
    console.log('Pack ID:', manifest.packId)
    console.log('Pack Name:', manifest.packName)
    console.log('Pack Version:', manifest.packVersion)
    console.log('Capabilities 数量:', manifest.capabilities?.length)
    console.log('Capabilities 列表:', manifest.capabilities?.map((c: any) => ({ id: c.id, type: c.type, displayName: c.displayName })))
    console.log('Agents 数量:', manifest.agents?.length)
  } catch (error: any) {
    console.error('❌ 编译失败:', error.message)
    console.error(error.stack)
  }
}

main().catch(console.error)
