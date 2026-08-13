import dotenv from 'dotenv'
import path from 'path'
dotenv.config({ path: path.resolve(__dirname, '../../../.env') })

let prisma: any

async function main() {
  const { prisma: p } = await import('../src/lib/prisma')
  prisma = p
  const { WorkflowSchedulerService } = await import('../src/lib/server/workflow/scheduler')

  console.log('正在查找工作空间及外贸工作流...')
  console.log('正在查找工作空间及外贸工作流...')
  const ws = await prisma.workspace.findFirst({
    where: { name: { contains: '外贸' } }
  })
  
  const workspaceId = ws?.id || 'default'
  // inquiry-followup 加上 workspace 前缀
  const workflowId = `${workspaceId}:inquiry-followup`

  console.log(`使用 Workspace ID: ${workspaceId}`)
  console.log(`使用 Workflow ID: ${workflowId}`)

  const testInputs = {
    inquiryContent: "公司名称：Ahmed LLC (阿联酋迪拜)...",
    companyName: "Ahmed LLC",
    tone: "专业商务 (Professional)"
  }

  try {
    const result = await WorkflowSchedulerService.runWorkflow({
      workflowId,
      inputs: testInputs,
      workspaceId,
    })
    console.log('工作流调度启动成功，返回结果：', JSON.stringify(result, null, 2))
  } catch (error: any) {
    console.error('❌ 执行失败！捕获到报错堆栈信息：')
    console.error(error.stack || error.message || error)
  }
}

main().catch(console.error).finally(() => prisma.$disconnect())
