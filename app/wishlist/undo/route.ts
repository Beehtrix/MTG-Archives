import { revalidatePath } from "next/cache";
import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { undoWishlistRemoval, WishlistUndoError } from "@/lib/wishlist-bulk";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get("host")) {
    return new Response("Reload Wishlist before undoing this removal.", { status: 403 });
  }
  const user = await requireLogin();
  const data = await request.formData();
  const query = new URL(request.url).searchParams;
  try {
    await undoWishlistRemoval(prisma, user.id, String(data.get("token") ?? ""));
    revalidatePath("/wishlist");
    query.set("undo", "restored");
  } catch (error) {
    if (!(error instanceof WishlistUndoError)) throw error;
    query.set("undo", error.conflict ? "conflict" : "expired");
  }
  return new Response(null, {
    status: 303, headers: { Location: "/wishlist?" + query.toString(), "Cache-Control": "private, no-store" },
  });
}
