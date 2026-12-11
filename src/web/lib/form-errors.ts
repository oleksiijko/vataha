/**
 * The core answers a bad body with "path: message; path: message" (`describeIssues` in
 * core/http/server.ts) and a refusal with one sentence. This puts each message next to the
 * field it is about; whatever no field claims is returned for the form as a whole.
 */
export function sortErrors<F extends string>(
  message: string,
  fieldOf: (path: string) => F | null,
): { fields: Partial<Record<F, string>>; form: string | null } {
  const fields: Partial<Record<F, string>> = {};
  const rest: string[] = [];
  for (const part of message.split("; ")) {
    const match = /^([A-Za-z]\w*(?:\.[^\s:]+)*): (.+)$/s.exec(part);
    const field = match?.[1] ? fieldOf(match[1]) : null;
    if (match?.[2] && field) {
      fields[field] ??= sentence(match[2]);
    } else {
      rest.push(part);
    }
  }
  return { fields, form: rest.length > 0 ? rest.join("; ") : null };
}

/** "Use one line" → "Use one line." */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
