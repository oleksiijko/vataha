/** Agent and Flow name identity: case conversion can introduce combining sequences. */
export function nameIdentity(name: string): string {
  return name.trim().toLowerCase().normalize("NFC");
}
