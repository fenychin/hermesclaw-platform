import pkg from "@prisma/client"
const { PrismaClient } = pkg

const prisma = new PrismaClient()

async function main() {
  const workflowRunColumns = await prisma.$queryRaw`
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_name = 'WorkflowRun'
    ORDER BY ordinal_position
  `
  console.log("WorkflowRun columns:")
  for (const col of workflowRunColumns) {
    console.log(`  - ${col.column_name} (${col.data_type})`)
  }

  const actionReceiptColumns = await prisma.$queryRaw`
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_name = 'ActionReceipt'
    ORDER BY ordinal_position
  `
  console.log("\nActionReceipt columns:")
  for (const col of actionReceiptColumns) {
    console.log(`  - ${col.column_name} (${col.data_type})`)
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect())
