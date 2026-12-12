import { Prisma, type PrismaClient, UserRole } from "@prisma/client";
import { isAdminUser } from "./auth-policy";

function slugify(value: string) {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "user"
  );
}

export async function ensureOwnerForUser(
  db: Pick<Prisma.TransactionClient, "player">,
  displayName: string,
  existingPlayerId?: string | null,
) {
  if (existingPlayerId) return existingPlayerId;
  const base = slugify(displayName);
  let name = base;
  let suffix = 1;
  while (await db.player.findUnique({ where: { name } }))
    name = `${base}-${suffix++}`;
  const player = await db.player.create({
    data: { name, displayName, active: true },
  });
  return player.id;
}

type AccountEdit = {
  username: string;
  displayName: string;
  email: string | null;
  role: UserRole;
  isActive: boolean;
  forcePasswordChange: boolean;
};

const accountAccess = {
  id: true, username: true, role: true, isActive: true, forcePasswordChange: true, playerId: true,
  player: { select: { isAdmin: true } },
} satisfies Prisma.UserSelect;

export async function updateAdminAccount(db: PrismaClient, actorId: string, targetId: string, edit: AccountEdit) {
  if (!edit.username) return "Username is required.";
  return db.$transaction(async tx => {
    // Serialize account governance with other edits and initial admin provisioning.
    // Read the actor and remaining administrators after taking the lock.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(734021, 1)::text`;
    const actor = await tx.user.findUnique({ where: { id: actorId }, select: accountAccess });
    if (!actor?.isActive || actor.forcePasswordChange || !isAdminUser(actor, actor.player))
      return "Active administrator access is required to save an account.";
    const target = await tx.user.findUnique({ where: { id: targetId }, select: accountAccess });
    if (!target) return "This account is no longer available.";
    if (targetId === actorId && !edit.isActive)
      return "You cannot deactivate your own account. Ask another active administrator to make this change.";
    const demoting = target.role === UserRole.ADMIN && edit.role !== UserRole.ADMIN;
    if (target.isActive && isAdminUser(target, target.player) &&
        (demoting || !edit.isActive || !isAdminUser(edit, target.player))) {
      const others = await tx.user.findMany({ where: { id: { not: targetId }, isActive: true }, select: accountAccess });
      if (!others.some(user => isAdminUser(user, user.player)))
        return "Keep at least one active administrator. Activate or promote another account first.";
    }
    const duplicate = await tx.user.findFirst({ where: {
      id: { not: targetId },
      OR: [{ username: { equals: edit.username, mode: "insensitive" } },
        ...(edit.email ? [{ email: { equals: edit.email, mode: Prisma.QueryMode.insensitive } }] : [])],
    }, select: { id: true } });
    if (duplicate) return "A user with that username or email already exists.";
    const playerId = await ensureOwnerForUser(tx, edit.displayName, target.playerId);
    await tx.user.update({ where: { id: targetId }, data: {
      ...edit, playerId, authSessions: { deleteMany: {} },
    } });
    await tx.player.update({ where: { id: playerId }, data: { displayName: edit.displayName, active: edit.isActive } });
    return "";
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
