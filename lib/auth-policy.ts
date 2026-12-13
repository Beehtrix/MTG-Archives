import { UserRole, type User } from "@prisma/client";

// Admin Mode is still required separately for elevated work.
export function isAdminUser(user?: Pick<User, "role"> | null) {
  return user?.role === UserRole.ADMIN;
}
