/** A Bun test command for sh and cmd. Script literals must not contain shell expansions or double quotes. */
export const bunLine = (script: string, executable = process.execPath) =>
  `"${executable}" -e "${script}"`;
