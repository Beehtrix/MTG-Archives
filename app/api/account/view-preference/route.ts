import { browserWriteError } from "@/lib/browser-request";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { preferenceSchemas, type PreferenceKey } from "@/lib/view-preferences";

const change = z.object({ viewer: z.string(), key: z.string(), value: z.unknown() }).strict();

export async function PATCH(request: Request) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  const parsed = change.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !Object.hasOwn(preferenceSchemas, parsed.data.key))
    return new Response(null, { status: 400 });
  const { viewer, key, value } = parsed.data;
  if (viewer !== user.id) return new Response(null, { status: 409 });
  if (value === null) {
    await prisma.$executeRaw`UPDATE "User" SET "viewPreferences" = "viewPreferences" - ${key}::text WHERE id = ${user.id}`;
  } else {
    const result = preferenceSchemas[key as PreferenceKey].safeParse(value);
    if (!result.success) return new Response(null, { status: 400 });
    // PostgreSQL updates one key under the row lock, preserving concurrent changes to other preferences.
    await prisma.$executeRaw`UPDATE "User" SET "viewPreferences" = jsonb_set(COALESCE("viewPreferences", '{}'::jsonb),
      ARRAY[${key}::text], ${JSON.stringify(result.data)}::jsonb) WHERE id = ${user.id}`;
  }
  return new Response(null, { status: 204 });
}
