// Reading command lines for permission rules (docs/ARCHITECTURE.md, section 19).
//
// An `allow` rule names a command word for word; a last word `*` allows any arguments after
// the words before it. A request matches only when it is one plain command this module can
// read with certainty. Anything a shell might expand, chain, redirect or reinterpret — on
// any platform — makes the line unreadable, and an unreadable line is never allowed by a
// rule: the user is asked as usual. A `deny` rule matches loosely instead; it is best-effort.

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
  // run a command they are handed in an argument or an option
  "find",
  "arch",
  "ssh",
  "tmux",
  "screen",
  "sandbox-exec",
  "unbuffer",
  "cross-env",
  "pkexec",
]);

/** The word that ends an allow rule allowing any arguments after the words before it. */
export const ANY_ARGUMENTS = "*";

/** Programs with subcommands: a one-word rule would allow every subcommand. */
const SUBCOMMANDS = new Set([
  "git",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "uv",
  "cargo",
  "go",
  "docker",
  "podman",
  "kubectl",
  "gh",
  "pip",
  "pip3",
  "pipx",
  "poetry",
  "conda",
  "brew",
  "apt",
  "apt-get",
  "dnf",
  "yum",
  "pacman",
  "gem",
  "bundle",
  "composer",
  "dotnet",
  "deno",
  "swift",
]);

/** An interpreter option that runs the code given right after it, e.g. `python -c`, `node -e`. */
const CODE_FLAG = /^(?:eval|--eval|--print|--require|-[a-z]*[cepr][a-z]*)(?:=.*)?$/i;

/** Git options before the subcommand that change what git runs or where. */
const GIT_REDIRECT = /^(?:-c|-C|--exec-path|--git-dir|--config-env)(?:=.*)?$/;

/** Shells whose `-c` / `-lc` form a request may wrap one command in (Codex does). */
const WRAPPING_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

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
  ["uv", "tool", "run"],
  ["uv", "run"],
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

/**
 * `sh -c "<line>"` or `zsh -lc "<line>"`, given as a line or as argv: the line inside, read
 * once more by the same rules. Null for anything else.
 */
function unwrapShell(command: string | readonly string[], platform: Platform): string[] | null {
  const words = typeof command === "string" ? tokenize(command, platform) : command;
  if (words?.length !== 3) return null;
  const [shell = "", flag, line = ""] = words;
  if (!PLAIN.test(shell) || !WRAPPING_SHELLS.has(programName(shell))) return null;
  return flag === "-c" || flag === "-lc" ? tokenize(line, platform) : null;
}

/** The words of a request's command, or null when it cannot be read with certainty. */
export function readCommand(
  command: string | readonly string[],
  platform: Platform,
): string[] | null {
  const argv =
    unwrapShell(command, platform) ??
    (typeof command === "string" ? tokenize(command, platform) : plainArgv(command));
  if (!argv) return null;
  // `NAME=value cmd` sets a variable for cmd; zsh expands `=cmd` to a path.
  if (argv[0]?.includes("=") || argv.some((w) => w.startsWith("="))) return null;
  return argv;
}

export const isLauncher = (word: string) => LAUNCHERS.has(programName(word));

/** How many option words follow `words[at]`, up to the first word that is not one. */
function optionsAfter(words: readonly string[], at: number): number {
  let n = 0;
  while (words[at + 1 + n]?.startsWith("-")) n++;
  return n;
}

/**
 * Which leading words a rule must name: the program, a runner's own words, and what they
 * run. `whole`: options come before what it runs, and an option may take a value, so only
 * the whole command, word for word, says what runs. `needed` is Infinity when nothing can
 * name it safely: an interpreter told to run code from an option, or git told by an option
 * to run elsewhere or otherwise.
 */
export function wordsToName(argv: readonly string[]): { needed: number; whole: boolean } {
  const words = argv.map((w, i) => (i === 0 ? programName(w) : w.toLowerCase()));
  const program = words[0] ?? "";
  // ponytail: any such word anywhere, also a script's own argument, asks; options taking a
  // value hide where the subcommand or script starts.
  if (program === "git" && argv.some((w) => GIT_REDIRECT.test(w))) {
    return { needed: Infinity, whole: false };
  }
  let needed = 1;
  let whole = false;
  if (INTERPRETER.test(program)) {
    const options = optionsAfter(words, 0);
    if (argv.some((w) => CODE_FLAG.test(w)) || words[options + 1] === "eval") {
      return { needed: Infinity, whole: false };
    }
    needed = options + 2;
    whole = options > 0;
  }
  // The runner's words anywhere after the program (options may come before them), the
  // longest runner first: `uv tool run` before `uv run`.
  for (const [first, ...rest] of RUNNERS) {
    if (program !== first) continue;
    for (let at = 1; at + rest.length <= words.length; at++) {
      if (!rest.every((w, i) => words[at + i] === w)) continue;
      const last = rest.length === 0 ? 0 : at + rest.length - 1;
      const options = optionsAfter(words, last);
      return {
        needed: Math.max(needed, last + options + 2),
        whole: whole || options > 0 || last > rest.length,
      };
    }
  }
  return { needed, whole };
}

/** A rule's words before a final `*`, and whether it allows any arguments after them. */
export function ruleWords(ruleArgv: readonly string[]): { words: string[]; any: boolean } {
  const any = ruleArgv.at(-1) === ANY_ARGUMENTS;
  return { words: any ? ruleArgv.slice(0, -1) : [...ruleArgv], any };
}

/**
 * Strict: one plain command that is the rule's words exactly, or, for a rule ending in `*`,
 * starts with them.
 */
export function commandMatchesStrictly(
  ruleArgv: readonly string[],
  command: string | readonly string[],
  platform: Platform,
): boolean {
  const argv = readCommand(command, platform);
  const { words, any } = ruleWords(ruleArgv);
  if (!argv || argv.length < words.length || (!any && argv.length !== words.length)) {
    return false;
  }
  if (isLauncher(argv[0] ?? "")) return false;
  if (!words.every((w, i) => argv[i] === w)) return false;
  const { needed, whole } = wordsToName(argv);
  return whole ? words.length === argv.length : words.length >= needed;
}

/**
 * Why an allow rule's command could never match, or null. Words a line could not produce,
 * a launcher, or an interpreter or runner without what it runs.
 */
export function allowCommandProblem(ruleArgv: readonly string[]): string | null {
  const { words, any } = ruleWords(ruleArgv);
  const shown = words.join(" ");
  if (words.length === 0) return `A rule needs a command before "${ANY_ARGUMENTS}".`;
  const bad = words.find((w) => !QUOTED.test(w) || w !== w.trim());
  if (bad !== undefined) {
    return `"${bad}" has characters an allowed command cannot contain, so "${shown}" would never match.`;
  }
  const program = words[0] ?? "";
  if (program.includes("=") || words.some((w) => w.startsWith("="))) {
    return `"${shown}" sets a variable or starts with "=", so it would never match.`;
  }
  if (isLauncher(program)) {
    return `"${program}" runs any command it is given, so a rule cannot allow it.`;
  }
  const { needed, whole } = wordsToName(words);
  if (needed === Infinity) {
    return `"${shown}" runs any command it is given, so a rule cannot allow it.`;
  }
  if (words.length === 1 && SUBCOMMANDS.has(programName(program))) {
    return `Name the subcommand, for example "git status".`;
  }
  if (words.length < needed) {
    return `"${shown}" runs code it is handed; name what it runs too, e.g. "${shown} <script>".`;
  }
  if (any && whole) {
    return `"${shown}" has options before what it runs, so it can be allowed only word for word: remove "${ANY_ARGUMENTS}".`;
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
