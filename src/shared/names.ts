import { nameInput } from "./contracts";
import { NAME_MAX } from "./limits";

/** Agent and Flow name identity: case conversion can introduce combining sequences. */
export function nameIdentity(name: string): string {
  return name.trim().toLowerCase().normalize("NFC");
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `taken` contains nameIdentity keys. Suffixes share the same UTF-16 input limit. */
export function unusedName(
  name: string,
  taken: ReadonlySet<string>,
  kind: "copy" | "imported",
): string {
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? ` (${kind})` : ` (${kind} ${number})`;
    let prefix = "";
    for (const { segment } of graphemes.segment(name)) {
      if (prefix.length + segment.length > NAME_MAX - suffix.length) break;
      prefix += segment;
    }
    const candidate = nameInput.parse(prefix.trimEnd() + suffix);
    if (!taken.has(nameIdentity(candidate))) return candidate;
  }
}
