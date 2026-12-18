import { Prisma, type PrismaClient, UserRole } from "@prisma/client";
import {
  AccountValidationError,
  normalizeDisplayName,
  normalizeEmail,
  normalizeUsername,
  validateAccountNames,
} from "./account-names";
import {
  ensureOwnerForUser,
  isUniqueConstraintError,
} from "./admin-account-update";

export type AdminAccountCreateInput = {
  username: unknown;
  email: unknown;
  displayName: unknown;
  password: unknown;
  confirmPassword: unknown;
  role: unknown;
  isActive: boolean;
  forcePasswordChange: boolean;
};

export async function createAdminAccount(
  db: PrismaClient,
  input: AdminAccountCreateInput,
  hashPassword: (password: string) => Promise<string>,
): Promise<string> {
  const password = String(input.password ?? "");
  const confirm = String(input.confirmPassword ?? "");
  if (password !== confirm) return "Temporary passwords must match.";
  const username = normalizeUsername(input.username);
  const email = normalizeEmail(input.email);
  const displayName = normalizeDisplayName(input.displayName, username);
  const nameError = validateAccountNames({ username, displayName });
  if (nameError) return nameError;
  const passwordHash = await hashPassword(password);
  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(734021, 1)::text`;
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
      const duplicateUser = await tx.user.findFirst({
        where: { OR: duplicateFilters },
      });
      if (duplicateUser) {
        throw new AccountValidationError(
          "A user with that username or email already exists.",
        );
      }
      const playerId = await ensureOwnerForUser(tx, displayName);
      await tx.user.create({
        data: {
          username,
          email,
          displayName,
          passwordHash,
          role: String(input.role) === "ADMIN" ? UserRole.ADMIN : UserRole.PLAYER,
          playerId,
          forcePasswordChange: input.forcePasswordChange,
          isActive: input.isActive,
        },
      });
    });
  } catch (error) {
    if (error instanceof AccountValidationError) return error.message;
    if (isUniqueConstraintError(error))
      return "A user with that username, email or display name already exists.";
    throw error;
  }
  return "";
}
