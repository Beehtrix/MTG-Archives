import { NextResponse } from "next/server";
import {
  CARD_REQUEST_LIMITS,
  cardRequestClientAddress,
  submitCardRequest,
} from "@/lib/card-requests";
import { browserWriteError } from "@/lib/browser-request";
import { notifyCardRequestReceived } from "@/lib/card-request-inbox";
import { publicInventoryUsername } from "@/lib/public-inventory-link";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

function reply(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: noStore });
}

// A guest sends a list of wanted cards to the owner of this public link.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ username: string }> },
) {
  // Same-origin JSON only: other sites cannot submit on a visitor's behalf.
  const rejected = browserWriteError(request, true);
  if (rejected) return rejected;
  const text = await request.text();
  if (Buffer.byteLength(text) > CARD_REQUEST_LIMITS.maxBodyBytes)
    return reply({ error: "This request is too large. Split it into smaller lists." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply({ error: "We couldn't read this request. Reload the page and try again." }, 400);
  }
  const outcome = await submitCardRequest(prisma, {
    username: publicInventoryUsername((await params).username),
    body,
    clientAddress: cardRequestClientAddress(request.headers),
    notify: notifyCardRequestReceived,
  });
  if (outcome.ok)
    return reply({ reference: outcome.reference, lineCount: outcome.lineCount, cardCount: outcome.cardCount }, 201);
  return reply({ error: outcome.error, code: outcome.code, issues: outcome.issues ?? [] }, outcome.status);
}
