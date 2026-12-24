export const TOKEN_PREFIX = "ach_";

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = btoa(String.fromCharCode(...bytes));
  return TOKEN_PREFIX + encoded.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
