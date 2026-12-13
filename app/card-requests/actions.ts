"use server";

import type { CardRequestStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireLogin } from "@/lib/auth";
import { CARD_REQUESTS_PATH, cardRequestHref, setCardRequestStatus } from "@/lib/card-request-inbox";
import { prisma } from "@/lib/prisma";

const statuses: CardRequestStatus[] = ["NEW", "IN_PROGRESS", "DONE", "DECLINED"];

/** Open a request as a Card Hunt; a new request moves to In progress. */
export async function openCardRequestHunt(form: FormData) {
  const user = await requireLogin();
  const id = String(form.get("requestId") ?? "");
  const request = id ? await prisma.cardRequest.findFirst({ where: { id, ownerUserId: user.id }, select: { status: true } }) : null;
  if (!request) redirect(`${CARD_REQUESTS_PATH}`);
  if (request.status === "NEW") {
    await setCardRequestStatus(prisma, user.id, id, "IN_PROGRESS");
    revalidatePath(CARD_REQUESTS_PATH);
    revalidatePath(cardRequestHref(id));
  }
  redirect(`/card-hunt?request=${encodeURIComponent(id)}`);
}

export async function changeCardRequestStatus(form: FormData) {
  const user = await requireLogin();
  const id = String(form.get("requestId") ?? "");
  const to = String(form.get("status") ?? "") as CardRequestStatus;
  if (!id || !statuses.includes(to)) redirect(CARD_REQUESTS_PATH);
  const result = await setCardRequestStatus(prisma, user.id, id, to);
  revalidatePath(CARD_REQUESTS_PATH);
  const href = cardRequestHref(id);
  revalidatePath(href);
  redirect(result.ok ? `${href}?moved=${to.toLowerCase()}` : `${href}?error=${result.code}`);
}
