// Runs in Bun and in the browser, so only Web Crypto is used.

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
export const ID_LENGTH = 12;
export const ID_PATTERN = /^[0-9a-z]{12}$/;

/** A random 12-character id (about 62 bits), safe in URLs, paths and branch names. */
export function newId(): string {
  // 252 is the largest multiple of 36 below 256; rejecting bytes above it keeps the ids uniform.
  let id = "";
  while (id.length < ID_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(ID_LENGTH * 2))) {
      if (byte < 252 && id.length < ID_LENGTH) id += ID_ALPHABET[byte % 36];
    }
  }
  return id;
}

/** A hex secret for tokens and MCP keys (32 bytes by default), or a short nonce for fences. */
export function randomHex(bytes = 32): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
