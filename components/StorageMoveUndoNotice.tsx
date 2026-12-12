import { revalidatePath } from "next/cache";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  latestStorageMove,
  StorageUndoError,
  undoStorageMove,
} from "@/lib/storage-move-undo";
import { StorageMoveUndoForm } from "./StorageMoveUndoForm";

async function undo(_previous: string, form: FormData) {
  "use server";
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const ownerId = scope?.mode === "admin" ? null : (user.playerId ?? "");
  try {
    await undoStorageMove(
      prisma,
      user.id,
      ownerId,
      String(form.get("receiptId") ?? ""),
    );
  } catch (error) {
    if (error instanceof StorageUndoError) return error.message;
    throw error;
  }
  revalidatePath("/inventory");
  revalidatePath("/locations");
  revalidatePath("/public/inventory");
  return "Storage move undone.";
}

export async function StorageMoveUndoNotice({
  actorId,
  ownerId,
}: {
  actorId: string;
  ownerId: string | null;
}) {
  const receipt = await latestStorageMove(prisma, actorId, ownerId);
  return <StorageMoveUndoForm receipt={receipt ?? null} action={undo} />;
}
