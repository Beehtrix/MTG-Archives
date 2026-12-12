import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { addManualWish } from "@/lib/manual-wishlist";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get("host"))
    return new Response("Reload Wishlist before adding a card.", { status: 403 });
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 303, headers: { Location: "/login" } });
  const data = await request.formData();
  if (!await addManualWish(user.id, data))
    return new Response("Select a specific card printing before adding it to your wishlist.", { status: 422 });
  revalidatePath("/wishlist");
  return new Response(null, {
    status: 303, headers: { Location: "/wishlist" + new URL(request.url).search, "Cache-Control": "private, no-store" },
  });
}
