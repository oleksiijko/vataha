// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.

const OPEN = "<agent_instructions_defined_by_the_user>\n";
const CLOSE = "</agent_instructions_defined_by_the_user>\n\nYour task:\n";

/** The first turn carries the user's Agent instructions; later messages stay unchanged. */
export function composeLaunchPrompt(
  settings: { instructions: string; skills: readonly string[] },
  prompt: string,
): string {
  const parts = [settings.instructions.trim()];
  if (settings.skills.length) {
    parts.push(
      `Skills to use for this task (load each before starting): ${settings.skills.map((name) => `/${name}`).join(", ")}`,
    );
  }
  const body = parts.filter(Boolean).join("\n\n");
  // A literal closing marker in instructions must not end the display wrapper early.
  return body
    ? `${OPEN}${body.replaceAll("</agent_instructions_defined_by_the_user>", "&lt;/agent_instructions_defined_by_the_user&gt;")}\n${CLOSE}${prompt}`
    : prompt;
}

export function splitLaunchPrompt(text: string): { instructions: string | null; prompt: string } {
  const end = text.startsWith(OPEN) ? text.indexOf(CLOSE, OPEN.length) : -1;
  if (end < 0) return { instructions: null, prompt: text };
  return {
    instructions: text.slice(OPEN.length, end).trimEnd(),
    prompt: text.slice(end + CLOSE.length),
  };
}
