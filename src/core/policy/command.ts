// Reading command lines for permission rules (docs/ARCHITECTURE.md, section 19).
//
// An `allow` rule names a command by its argv prefix. A request matches only when it is one
// plain command this module can read with certainty. Anything a shell might expand, chain,
// redirect or reinterpret — on any platform — makes the line unreadable, and an unreadable
// line is never allowed by a rule: the user is asked as usual. A `deny` rule matches
// loosely instead, because refusing too much is safe.

export type Platform = NodeJS.Platform;

/**
 * Characters a word may hold without quotes. Everything else is special somewhere: in POSIX
 * shells, cmd.exe or PowerShell (`@` splats, `,` builds arrays, `%` expands in cmd, `~`
 * expands to a home folder, `#` starts a comment, `\` escapes, `*?[]{}` glob).
 */
const PLAIN = /^[\p{L}\p{M}\p{N}_\-./:=+]+$/u;
/** Inside a quoted word, also spaces. Quotes are allowed only around a whole word. */
const QUOTED = /^[\p{L}\p{M}\p{N}_\-./:=+ ]+$/u;

/** Programs that run whatever they are given; a rule can never allow them. */
const LAUNCHERS = new Set([
  // shells
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "mksh",
  "ash",
  "fish",
  "csh",
  "tcsh",
  "busybox",
  "cmd",
  "powershell",
  "pwsh",
  "wsl",
  // launchers and wrappers
  "env",
  "xargs",
  "sudo",
  "doas",
  "su",
  "runas",
  "nohup",
  "time",
  "nice",
  "ionice",
  "timeout",
  "stdbuf",
  "setsid",
  "chroot",
  "unshare",
  "nsenter",
  "taskset",
  "chrt",
  "flock",
  "watch",
  "script",
  "strace",
  "ltrace",
  "caffeinate",
  "exec",
  "eval",
  "command",
  "builtin",
  "source",
  ".",
  "start",
  "parallel",
  "systemd-run",
  "launchctl",
  "open",
  "wscript",
  "cscript",
  "mshta",
  "rundll32",
  "regsvr32",
  "invoke-expression",
  "iex",
  "start-process",
]);

/** Programs that run code they are handed: a rule must also name what they run. */
const INTERPRETER =
  /^(?:python[0-9.]*|pythonw|py|pypy[0-9.]*|node|nodejs|deno|bun|ruby|irb|perl|php|lua|luajit|tclsh|rscript|osascript|java|dotnet|julia|elixir|erl|swift)$/;

/** Package runners: they fetch and run a package, so a rule must name the package. */
const RUNNERS: readonly (readonly string[])[] = [
  ["npx"],
  ["bunx"],
  ["pnpx"],
  ["uvx"],
  ["bun", "x"],
  ["npm", "exec"],
  ["npm", "x"],
  ["pnpm", "dlx"],
  ["pnpm", "exec"],
  ["yarn", "dlx"],
  ["yarn", "exec"],
  ["pipx", "run"],
  ["uv", "run"],
  ["uv", "tool", "run"],
  ["deno", "run"],
];

/** The program's bare name: lower case, without folders or a Windows extension. */
export function programName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word;
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/, "");
}

/**
 * Splits one command line into words, or returns null when it is not one plain command:
 * an empty line, a character outside the safe set, a quote that does not wrap a whole word,
 * an empty quoted word, or single quotes on Windows (cmd.exe does not treat them as quotes).
 * Only spaces and tabs separate words; a line break anywhere makes the line unreadable.
 */
export function tokenize(line: string, platform: Platform): string[] | null {
  const text = line.replace(/^[ \t]+|[ \t]+$/g, "");
  if (text === "") return null;
  const words: string[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === '"' || (c === "'" && platform !== "win32")) {
      const end = text.indexOf(c, i + 1);
      if (end === -1) return null;
      const body = text.slice(i + 1, end);
      const after = text[end + 1];
      if (!QUOTED.test(body) || (after !== undefined && after !== " " && after !== "\t")) {
        return null;
      }
      words.push(body);
      i = end + 1;
      continue;
    }
    let end = i;
    while (end < text.length && text[end] !== " " && text[end] !== "\t") end++;
    const word = text.slice(i, end);
    if (!PLAIN.test(word)) return null;
    words.push(word);
    i = end;
  }
  return words;
}

/** An argv the engine gave as an array: every word must be plain, as in a line. */
function plainArgv(argv: readonly string[]): string[] | null {
  return argv.length > 0 && argv.every((w) => PLAIN.test(w)) ? [...argv] : null;
}

/** The words of a request's command, or null when it cannot be read with certainty. */
export function readCommand(
  command: string | readonly string[],
  platform: Platform,
): string[] | null {
  const argv = typeof command === "string" ? tokenize(command, platform) : plainArgv(command);
  if (!argv) return null;
  // `NAME=value cmd` sets a variable for cmd; zsh expands `=cmd` to a path.
  if (argv[0]?.includes("=") || argv.some((w) => w.startsWith("="))) return null;
  return argv;
}

export const isLauncher = (word: string) => LAUNCHERS.has(programName(word));

/** How many leading words a rule must name: the program, a runner's own words, and what they run. */
export function wordsToName(argv: readonly string[]): number {
  const words = argv.map((w, i) => (i === 0 ? programName(w) : w.toLowerCase()));
  let needed = INTERPRETER.test(words[0] ?? "") ? 2 : 1;
  for (const runner of RUNNERS) {
    if (runner.every((w, i) => words[i] === w)) needed = Math.max(needed, runner.length + 1);
  }
  return needed;
}

/** Strict: one plain command whose argv starts with the rule's words, exactly. */
export function commandMatchesStrictly(
  ruleArgv: readonly string[],
  command: string | readonly string[],
  platform: Platform,
): boolean {
  const argv = readCommand(command, platform);
  if (!argv || argv.length < ruleArgv.length) return false;
  if (isLauncher(argv[0] ?? "")) return false;
  if (!ruleArgv.every((w, i) => argv[i] === w)) return false;
  return ruleArgv.length >= wordsToName(argv);
}

/**
 * Why an allow rule's command could never match, or null. Words a line could not produce,
 * a launcher, or an interpreter or runner without what it runs.
 */
export function allowCommandProblem(ruleArgv: readonly string[]): string | null {
  const shown = ruleArgv.join(" ");
  const bad = ruleArgv.find((w) => !QUOTED.test(w) || w !== w.trim());
  if (bad !== undefined) {
    return `"${bad}" has characters an allowed command cannot contain, so "${shown}" would never match.`;
  }
  const program = ruleArgv[0] ?? "";
  if (program.includes("=") || ruleArgv.some((w) => w.startsWith("="))) {
    return `"${shown}" sets a variable or starts with "=", so it would never match.`;
  }
  if (isLauncher(program)) {
    return `"${program}" runs any command it is given, so a rule cannot allow it.`;
  }
  const needed = wordsToName(ruleArgv);
  if (ruleArgv.length < needed) {
    return `"${shown}" runs code it is handed; name what it runs too, e.g. "${shown} <script>".`;
  }
  return null;
}

/** Lower-case words with quotes and backslashes removed and Windows extensions dropped. */
function looseWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/["'`\\^]/g, "")
    .split(/[^\p{L}\p{M}\p{N}_.-]+/u)
    .map((w) => w.replace(/\.(?:exe|cmd|bat|com|ps1)$/, ""))
    .filter((w) => w !== "");
}

/** Whether `needle` appears in `haystack` in order, other words in between allowed. */
function inOrder(needle: readonly string[], haystack: readonly string[]): boolean {
  let at = 0;
  for (const word of haystack) {
    if (word === needle[at]) at++;
    if (at === needle.length) return true;
  }
  return needle.length === 0;
}

/** Loose: the rule's words appear in order in the command or in the request's title. */
export function commandMatchesLoosely(
  ruleArgv: readonly string[],
  command: string | readonly string[] | null,
  title: string,
): boolean {
  const needle = looseWords(ruleArgv.join(" "));
  if (needle.length === 0) return false;
  const text = command === null ? "" : typeof command === "string" ? command : command.join(" ");
  return inOrder(needle, looseWords(text)) || inOrder(needle, looseWords(title));
}
