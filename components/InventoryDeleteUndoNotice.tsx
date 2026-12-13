import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { requireLogin, getAccessScope } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { DeckTradeWriteError } from "@/lib/deck-write-fence";
import { InventoryDeleteUndoError, latestDeletedLot, restoreDeletedLot } from "@/lib/inventory-delete-undo";
import { InventoryDeleteUndoForm } from "./InventoryDeleteUndoForm";

async function undo(form: FormData) {
  "use server";
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  try {
    await prisma.$transaction(tx => restoreDeletedLot(tx, user.id, scope?.mode === "admin" ? null : user.playerId ?? "", String(form.get("token") ?? "")), { timeout: 30_000 });
  } catch (error) {
    if (error instanceof InventoryDeleteUndoError || error instanceof DeckTradeWriteError) return error.message;
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2003", "P2034"].includes(error.code)) return "The inventory or its references changed after deletion.";
    throw error;
  }
  for (const path of ["/inventory", "/public/inventory", "/locations", "/decks", "/trades", "/wishlist"]) revalidatePath(path);
  return "";
}

export async function InventoryDeleteUndoNotice({ actorId, ownerId }: { actorId: string; ownerId: string | null }) {
  const receipt = await latestDeletedLot(prisma, actorId, ownerId);
  return <InventoryDeleteUndoForm receipt={receipt ?? null} action={undo} />;
}
