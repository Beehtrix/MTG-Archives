import { revalidatePath } from "next/cache";
import { getAccessScope, getCurrentUser } from "@/lib/auth";
import { createCsvPreview, CsvPreviewError } from "@/lib/import-csv-preview";
import { CsvUploadError, readCsvUpload } from "@/lib/import-csv-upload";
import { prisma } from "@/lib/prisma";

function seeOther(location: string) {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get("host"))
    return new Response("Reload the import page before uploading.", { status: 403 });
  const user = await getCurrentUser();
  if (!user) return seeOther("/login");
  const admin = (await getAccessScope(user))?.mode === "admin";
  try {
    const { form, file } = await readCsvUpload(request);
    const ownerId = admin ? String(form.get("selectedPlayerId") ?? "") : user.playerId;
    if (!ownerId || (admin && !await prisma.player.findFirst({
      where: { id: ownerId, active: true }, select: { id: true },
    }))) throw new CsvUploadError("owner");
    const policy = String(form.get("duplicateBehavior"));
    const batchId = await createCsvPreview(file, ownerId, user.id,
      ["add", "separate", "preview"].includes(policy) ? policy : "add");
    revalidatePath("/imports");
    return seeOther(`/imports?batchId=${encodeURIComponent(batchId)}#import-review`);
  } catch (error) {
    if (error instanceof CsvUploadError || error instanceof CsvPreviewError) {
      const code = error instanceof CsvUploadError ? error.code : "format";
      return seeOther(`/imports?view=csv&uploadError=${code}`);
    }
    throw error;
  }
}
