"use server";

import { requireLogin } from "@/lib/auth";
import { listPageSizes } from "@/lib/list-browse";
import { prisma } from "@/lib/prisma";

export async function saveListPageSize(size: number) {
  const user = await requireLogin();
  if (!listPageSizes.some(value => value === size)) throw new Error("Unsupported page size.");
  await prisma.user.update({ where: { id: user.id }, data: { listPageSize: size } });
}
