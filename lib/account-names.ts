export const ACCOUNT_NAME_MAX_LENGTH = 80;
export const PUBLIC_DISPLAY_NAME_MAX_LENGTH = 80;

export class AccountValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountValidationError";
  }
}

export function normalizeUsername(value: unknown): string {
  return String(value ?? "").trim();
}

export function normalizeEmail(value: unknown): string | null {
  return String(value ?? "").trim().toLowerCase() || null;
}

/** Trim first, then fall back to the username when the trimmed display name is empty. */
export function normalizeDisplayName(
  displayName: unknown,
  username: unknown,
): string {
  const trimmed = String(displayName ?? "").trim();
  return trimmed || normalizeUsername(username);
}

export function normalizePublicDisplayName(value: unknown): string | null {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.length > PUBLIC_DISPLAY_NAME_MAX_LENGTH)
    throw new AccountValidationError(
      `Public display names must be ${PUBLIC_DISPLAY_NAME_MAX_LENGTH} characters or fewer.`,
    );
  return trimmed;
}

export function validateAccountNames(input: {
  username: string;
  displayName: string;
}): string {
  if (!input.username) return "Username is required.";
  if (input.username.length > ACCOUNT_NAME_MAX_LENGTH)
    return `Usernames must be ${ACCOUNT_NAME_MAX_LENGTH} characters or fewer.`;
  if (!input.displayName) return "Display name is required.";
  if (input.displayName.length > ACCOUNT_NAME_MAX_LENGTH)
    return `Display names must be ${ACCOUNT_NAME_MAX_LENGTH} characters or fewer.`;
  return "";
}
