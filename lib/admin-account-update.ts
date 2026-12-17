import { Prisma, type PrismaClient, UserRole } from "@prisma/client";
import { isAdminUser } from "./auth-policy";
import {
  AccountValidationError,
  normalizeDisplayName,
  normalizeEmail,
  normalizeUsername,
  validateAccountNames,
} from "./account-names";

const DISPLAY_NAME_TAKEN =
  "An owner with that display name already exists. Choose a different display name.";

export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "P2002"
  );
}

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
  if (await db.player.findUnique({ where: { displayName } }))
    throw new AccountValidationError(DISPLAY_NAME_TAKEN);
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
} satisfies Prisma.UserSelect;

export async function updateAdminAccount(db: PrismaClient, actorId: string, targetId: string, edit: AccountEdit) {
  const username = normalizeUsername(edit.username);
  const displayName = normalizeDisplayName(edit.displayName, username);
  const email = normalizeEmail(edit.email);
  const nameError = validateAccountNames({ username, displayName });
  if (nameError) return nameError;
  try {
    return await db.$transaction(async tx => {
      // Serialize account governance with other edits and initial admin provisioning.
      // Read the actor and remaining administrators after taking the lock.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(734021, 1)::text`;
      const actor = await tx.user.findUnique({ where: { id: actorId }, select: accountAccess });
      if (!actor?.isActive || actor.forcePasswordChange || !isAdminUser(actor))
        return "Active administrator access is required to save an account.";
      const target = await tx.user.findUnique({ where: { id: targetId }, select: accountAccess });
      if (!target) return "This account is no longer available.";
      if (targetId === actorId && !edit.isActive)
        return "You cannot deactivate your own account. Ask another active administrator to make this change.";
      if (target.isActive && !target.forcePasswordChange && isAdminUser(target) &&
          (!edit.isActive || edit.forcePasswordChange || !isAdminUser(edit))) {
        const other = await tx.user.findFirst({ where: {
          id: { not: targetId }, role: UserRole.ADMIN, isActive: true, forcePasswordChange: false,
        }, select: { id: true } });
        if (!other)
          return "Keep at least one active administrator who can use admin tools. Have another administrator complete sign-in first.";
      }
      const duplicateFilters: Prisma.UserWhereInput[] = [
        { username: { equals: username, mode: "insensitive" } },
        { email: { equals: username, mode: "insensitive" } },
      ];
      if (email) {
        duplicateFilters.push(
          { username: { equals: email, mode: "insensitive" } },
          { email: { equals: email, mode: "insensitive" } },
        );
      }
      const duplicate = await tx.user.findFirst({ where: {
        id: { not: targetId },
        OR: duplicateFilters,
      }, select: { id: true, username: true, email: true } });
      if (duplicate) {
        const duplicateUsername = duplicate.username.toLowerCase();
        const duplicateEmail = duplicate.email?.toLowerCase() ?? null;
        const nextUsername = username.toLowerCase();
        const nextEmail = email?.toLowerCase() ?? null;
        if (duplicateUsername === nextUsername)
          return "That username is already in use by another account.";
        if (nextEmail && duplicateEmail === nextEmail)
          return "That email is already in use by another account.";
        if (duplicateEmail === nextUsername)
          return "That username matches another account's email. Choose a different username.";
        if (nextEmail && duplicateUsername === nextEmail)
          return "That email matches another account's username. Choose a different email.";
        return "A user with that username or email already exists.";
      }
      if (target.playerId) {
        const conflictingOwner = await tx.player.findFirst({
          where: { displayName, id: { not: target.playerId } },
          select: { id: true },
        });
        if (conflictingOwner) return DISPLAY_NAME_TAKEN;
      }
      const playerId = await ensureOwnerForUser(tx, displayName, target.playerId);
      await tx.user.update({ where: { id: targetId }, data: {
        username, email, displayName, role: edit.role, isActive: edit.isActive,
        forcePasswordChange: edit.forcePasswordChange, playerId, authSessions: { deleteMany: {} },
      } });
      await tx.player.update({ where: { id: playerId }, data: { displayName, active: edit.isActive } });
      return "";
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof AccountValidationError) return error.message;
    if (isUniqueConstraintError(error))
      return "That username, email or display name is already in use by another account.";
    throw error;
  }
}
