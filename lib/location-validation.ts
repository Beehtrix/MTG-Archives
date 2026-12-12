/** Validation failures whose messages can be displayed to the location owner. */
export class LocationValidationError extends Error {}

export function locationFormError(error: unknown, fallback: string) {
  if (error instanceof LocationValidationError) return { error: error.message };
  console.error("[locations] Form submission failed", error);
  return { error: fallback };
}
