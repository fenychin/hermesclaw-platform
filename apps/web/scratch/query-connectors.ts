import "dotenv/config";
import { prisma } from "../src/lib/prisma";

async function run() {
  const conn = await prisma.connector.findUnique({ where: { id: "conn-007" } });
  console.log("conn-007 full record:");
  console.log(JSON.stringify(conn, null, 2));
}

run().catch(console.error);
