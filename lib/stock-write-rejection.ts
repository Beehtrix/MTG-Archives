import { Prisma } from "@prisma/client";

export const stockRejectionMessage = "The inventory change was rejected. Refresh the plan and choose available ordinary stock.";

// These errors prove that the database rejected a write. Connection loss or a
// transaction timeout can leave the commit outcome unknown and must be retried
// with the original confirmation.
export function rejectedStockWrite(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (["P2002", "P2003", "P2004", "P2014", "P2025", "P2034"].includes(error.code)) return true;
    return error.code === "P2010" && /^(23[0-9A-Z]{3}|40001|40P01)$/.test(String(error.meta?.code));
  }
  return error instanceof Prisma.PrismaClientUnknownRequestError &&
    /PostgresError\s*\{\s*code:\s*"(?:23[0-9A-Z]{3}|40001|40P01)"/.test(error.message);
}
