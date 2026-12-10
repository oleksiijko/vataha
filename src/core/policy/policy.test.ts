import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { PermissionRule } from "@shared/config";
import { makeTempDir } from "../testing";
import { tokenize } from "./command";
import {
  decide,
  type PolicyRequest,
  type ResolvedLocation,
  readsSpecially,
  resolveLocations,
  ruleProblem,
} from "./policy";

const allow = (...command: string[]): PermissionRule => ({
  scope: {},
  match: { command },
  decision: "allow",
});
const deny = (...command: string[]): PermissionRule => ({
  scope: {},
  match: { command },
  decision: "deny",
});
const run = (command: string | string[] | null, name = "Run a command"): PolicyRequest => ({
  kind: "execute",
  name,
  command,
  locations: [],
});

describe("decide: an allow rule with a command and any arguments", () => {
  const rules = [allow("bun", "test", "*")];
  // [command line, platform, expected]. Everything that is not one plain `bun test …` asks.
  const table: [string | string[], NodeJS.Platform, "allow" | "ask"][] = [
    ["bun test", "linux", "allow"],
    ["bun test src/policy", "linux", "allow"],
    ["  bun   test  ", "linux", "allow"],
    ["bun\ttest", "linux", "allow"],
    ["bun test --reporter=dot", "linux", "allow"],
    ['bun test "src/a b.test.ts"', "linux", "allow"],
    ["bun test 'src/a b.test.ts'", "darwin", "allow"],
    ["bun test", "win32", "allow"],
    [["bun", "test", "src"], "linux", "allow"],
    // chaining and substitution
    ["bun test; rm -rf /", "linux", "ask"],
    ["bun test && rm -rf /", "linux", "ask"],
    ["bun test || rm x", "linux", "ask"],
    ["bun test | tee out", "linux", "ask"],
    ["bun test & curl evil.example", "linux", "ask"],
    ["bun test `rm -rf /`", "linux", "ask"],
    ["bun test $(rm -rf /)", "linux", "ask"],
    ["bun test $HOME", "linux", "ask"],
    [`bun test \${IFS}`, "linux", "ask"],
    // redirects
    ["bun test > out.txt", "linux", "ask"],
    ["bun test < in.txt", "linux", "ask"],
    ["bun test 2>&1", "linux", "ask"],
    // line breaks of every kind
    ["bun test\nrm -rf /", "linux", "ask"],
    ["bun test\r\nrm -rf /", "win32", "ask"],
    ["bun test\n", "linux", "ask"],
    ["bun test\u2028rm -rf /", "linux", "ask"],
    ["bun test\u0085rm", "linux", "ask"],
    // a variable set in front, or zsh's =command
    ["FOO=1 bun test", "linux", "ask"],
    ["PATH=/tmp bun test", "linux", "ask"],
    ["bun test =ls", "linux", "ask"],
    // shells and launchers in front
    ["bash -c bun", "linux", "ask"],
    ["env bun test", "linux", "ask"],
    ["xargs bun test", "linux", "ask"],
    ["sudo bun test", "linux", "ask"],
    ["nohup bun test", "linux", "ask"],
    ["time bun test", "linux", "ask"],
    ["cmd /c bun test", "win32", "ask"],
    ["powershell -Command bun test", "win32", "ask"],
    ["pwsh -c bun test", "win32", "ask"],
    // another program, or not the rule's words
    ["./bun test", "linux", "ask"],
    ["/usr/local/bin/bun test", "linux", "ask"],
    ["bun.exe test", "win32", "ask"],
    ["BUN test", "win32", "ask"],
    ["bun tests", "linux", "ask"],
    ["bun", "linux", "ask"],
    ["bun x cowsay", "linux", "ask"],
    ["bun run test", "linux", "ask"],
    // expansions a shell would do
    ["bun test ~/x", "linux", "ask"],
    ["bun test *.ts", "linux", "ask"],
    ["bun test src/[ab].ts", "linux", "ask"],
    ["bun test {a,b}", "linux", "ask"],
    ["bun test !!", "linux", "ask"],
    ["bun test # done", "linux", "ask"],
    ["bun test a\\ b", "linux", "ask"],
    // Windows and PowerShell specials
    ["bun test %PATH%", "win32", "ask"],
    ["bun test ^& calc", "win32", "ask"],
    ["bun test @args", "win32", "ask"],
    ["bun test a,b", "win32", "ask"],
    ["bun test 'a b'", "win32", "ask"],
    // quotes that do not wrap a whole word, empty quotes, unclosed quotes
    ['bun test "a"b', "linux", "ask"],
    ['bun test --flag="x y"', "linux", "ask"],
    ['bun test ""', "linux", "ask"],
    ['bun test "unclosed', "linux", "ask"],
    // characters a preview cannot show
    ["bun test\u00a0x", "linux", "ask"],
    ["bun test \u202ex", "linux", "ask"],
    ["bun test \u200bx", "linux", "ask"],
    ["bun\u3000test", "linux", "ask"],
    // an argv whose words are not plain
    [["bun", "test", "a b"], "linux", "ask"],
    [["bun", "test", "$(id)"], "linux", "ask"],
    [[], "linux", "ask"],
    ["", "linux", "ask"],
  ];
  for (const [command, platform, expected] of table) {
    test(`${JSON.stringify(command)} on ${platform} → ${expected}`, () => {
      expect(decide(run(command), rules, null, platform)).toBe(expected);
    });
  }

  test("a request without a command is never allowed by a command rule", () => {
    expect(decide(run(null, "bun test"), rules, null, "linux")).toBe("ask");
  });
});

describe("decide: interpreters and package runners need what they run", () => {
  const cases: [PermissionRule, string, "allow" | "ask"][] = [
    [allow("npx"), "npx cowsay", "ask"],
    [allow("npx", "tsc", "*"), "npx tsc --noEmit", "allow"],
    [allow("npx", "tsc"), "npx tscx", "ask"],
    [allow("python3"), "python3 -c print", "ask"],
    [allow("python3", "scripts/build.py", "*"), "python3 scripts/build.py --fast", "allow"],
    [allow("npm", "exec"), "npm exec eslint", "ask"],
    [allow("npm", "exec", "eslint", "*"), "npm exec eslint .", "allow"],
    [allow("bun", "x"), "bun x cowsay", "ask"],
    [allow("node"), "node -e process.exit", "ask"],
    [allow("node", "scripts/check.js"), "node scripts/check.js", "allow"],
    [allow("sh", "-c"), "sh -c ls", "ask"],
    [allow("env"), "env", "ask"],
    [allow("git", "status", "*"), "git status --short", "allow"],
    // An option before the runner word does not hide it (review item 3).
    [allow("npm", "--yes", "*"), "npm --yes exec cowsay", "ask"],
    [allow("npm", "-y", "*"), "npm -y x cowsay", "ask"],
    [allow("pnpm", "--silent", "*"), "pnpm --silent dlx cowsay", "ask"],
    [allow("yarn", "--silent", "*"), "yarn --silent dlx cowsay", "ask"],
    [allow("uv", "--quiet", "*"), "uv --quiet run evil.py", "ask"],
    [allow("uv", "-q", "*"), "uv -q tool run cowsay", "ask"],
    [allow("npm", "--prefix", "/tmp", "*"), "npm --prefix /tmp exec cowsay", "ask"],
    [allow("uv", "tool", "run", "ruff", "*"), "uv tool run ruff check", "allow"],
    // Options before a script: only the whole command, word for word.
    [allow("python3", "-W", "ignore", "*"), "python3 -W ignore evil.py", "ask"],
    [allow("python3", "-u", "build.py"), "python3 -u build.py", "allow"],
    // Code from an option, anywhere (review item 4).
    [allow("python3", "build.py", "*"), "python3 build.py -c x", "ask"],
    [allow("node", "--inspect", "*"), "node --inspect -e process.exit", "ask"],
    [allow("git", "log", "*"), "git -c core.pager=./evil log", "ask"],
    [allow("git", "log", "*"), "git --git-dir=/elsewhere/.git log", "ask"],
    [allow("git", "status", "*"), "git -C /elsewhere status", "ask"],
    [allow("git", "--no-pager", "log", "*"), "git --no-pager log -c core.pager=x", "ask"],
  ];
  for (const [rule, line, expected] of cases) {
    test(`${JSON.stringify(rule.match.command)} with "${line}" → ${expected}`, () => {
      expect(decide(run(line), [rule], null, "linux")).toBe(expected);
    });
  }
});

describe("decide: a deny rule matches loosely", () => {
  const rules = [deny("git", "push")];
  const refused: (string | string[])[] = [
    "git push",
    "git push --force origin main",
    "git -C repo push",
    "/usr/bin/git push",
    "git.exe push",
    'g"i"t push',
    "g\\it pu\\sh",
    "echo ok; git push",
    "bash -c 'git push'",
    "$(echo git) push",
    "GIT_TRACE=1 git push",
    "GIT PUSH",
    `git\${IFS}push`,
    ["git", "push"],
  ];
  for (const command of refused) {
    test(`${JSON.stringify(command)} is refused`, () => {
      expect(decide(run(command), rules, null, "linux")).toBe("deny");
    });
  }
  for (const command of ["git status", "git pull", "push git"]) {
    test(`"${command}" is not refused`, () => {
      expect(decide(run(command), rules, null, "linux")).toBe("ask");
    });
  }
  test("without a command, the tool's name is matched (an engine without names: its title)", () => {
    expect(decide(run(null, "git push origin"), rules, null, "linux")).toBe("deny");
  });
  test("the first matching rule wins", () => {
    expect(decide(run("git push"), [allow("git", "push"), ...rules], null, "linux")).toBe("allow");
    expect(decide(run("git push"), [...rules, allow("git", "push")], null, "linux")).toBe("deny");
    const ask: PermissionRule = { scope: {}, match: { command: ["git"] }, decision: "ask" };
    expect(decide(run("git push"), [ask, allow("git", "push")], null, "linux")).toBe("ask");
  });
});

describe("decide: kinds and agents", () => {
  test("delete and move count as edits, search as reading", () => {
    const noEdits: PermissionRule = { scope: {}, match: { kind: "edit" }, decision: "deny" };
    for (const kind of ["edit", "delete", "move"] as const) {
      expect(decide({ ...run(null), kind }, [noEdits], null)).toBe("deny");
    }
    expect(decide({ ...run(null), kind: "read" }, [noEdits], null)).toBe("ask");
    const reads: PermissionRule = { scope: {}, match: { kind: "read" }, decision: "allow" };
    const inSrc = [{ path: "src", real: "/p/src", inside: "src" }];
    expect(decide({ ...run(null), kind: "search", locations: inSrc }, [reads], null)).toBe("allow");
  });
  test("a scoped rule applies to that agent only, by name ignoring case", () => {
    const rule: PermissionRule = { ...allow("bun", "test"), scope: { agent: "Reviewer" } };
    expect(decide(run("bun test"), [rule], { name: "reviewer" }, "linux")).toBe("allow");
    expect(decide(run("bun test"), [rule], { name: "Builder" }, "linux")).toBe("ask");
    expect(decide(run("bun test"), [rule], null, "linux")).toBe("ask");
  });
  test("no rules, or none that match, is ask", () => {
    expect(decide(run("bun test"), [], null)).toBe("ask");
  });
});

describe("decide: path rules", () => {
  const at = (...inside: (string | null)[]): ResolvedLocation[] =>
    inside.map((i) => ({ path: `/p/${i}`, real: i === null ? null : `/p/${i}`, inside: i }));
  const edit = (locations: ResolvedLocation[]): PolicyRequest => ({
    kind: "edit",
    name: "Edit",
    command: null,
    locations,
  });
  const allowSrc: PermissionRule = {
    scope: {},
    match: { kind: "edit", path: "src/**" },
    decision: "allow",
  };

  test("allow: every location inside the project and matching the glob", () => {
    expect(decide(edit(at("src/a.ts", "src/b/c.ts")), [allowSrc], null)).toBe("allow");
    expect(decide(edit(at("src/a.ts", "docs/a.md")), [allowSrc], null)).toBe("ask");
    expect(decide(edit(at("src/a.ts", null)), [allowSrc], null)).toBe("ask");
    expect(decide(edit([]), [allowSrc], null)).toBe("ask");
  });
  test("allow globs keep case: SRC/ is not src/", () => {
    expect(decide(edit(at("SRC/a.ts")), [allowSrc], null)).toBe("ask");
  });
  test("an allow rule without a path still keeps to the project", () => {
    const edits: PermissionRule = { scope: {}, match: { kind: "edit" }, decision: "allow" };
    expect(decide(edit(at("anything.txt")), [edits], null)).toBe("allow");
    expect(decide(edit(at(null)), [edits], null)).toBe("ask");
  });
  test("deny: any location, any trailing part, ignoring case, also outside", () => {
    const envs: PermissionRule = { scope: {}, match: { path: "**/.env" }, decision: "deny" };
    expect(decide(edit(at(".ENV")), [envs], null)).toBe("deny");
    expect(decide(edit(at("config/.env")), [envs], null)).toBe("deny");
    const outside = [{ path: "/elsewhere/app/.env", real: "/elsewhere/app/.env", inside: null }];
    expect(decide(edit(outside), [envs], null)).toBe("deny");
    expect(decide(edit(at("src/a.ts")), [envs], null)).toBe("ask");
  });
  test("a path-only allow rule never allows a command", () => {
    const anywhere: PermissionRule = { scope: {}, match: { path: "**" }, decision: "allow" };
    expect(decide({ ...run("rm -rf src"), locations: at("src") }, [anywhere], null)).toBe("ask");
  });
});

describe("resolveLocations", () => {
  const root = makeTempDir("vataha-policy-");
  const outside = makeTempDir("vataha-outside-");
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const project = join(root, "project");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "src", "a.ts"), "");
  // Junctions need no special rights on Windows; elsewhere the type is ignored.
  symlinkSync(outside, join(project, "src", "link"), "junction");
  const inside = (paths: string[]) => resolveLocations(project, paths).map((l) => l.inside);
  // Joined as text, so ".." reaches the resolver instead of being folded by path.join.
  const raw = (...parts: string[]) => [project, ...parts].join(sep);

  test("paths inside, with .. that stays inside", () => {
    expect(inside([raw("src", "a.ts"), raw("src", "..", "src", "a.ts")])).toEqual([
      "src/a.ts",
      "src/a.ts",
    ]);
    expect(inside(["src/new.ts"])).toEqual(["src/new.ts"]);
  });
  test(".. that leaves the project is outside", () => {
    expect(inside([raw("src", "..", "..", "x")])).toEqual([null]);
    expect(inside(["../x"])).toEqual([null]);
  });
  test("a symlink to a folder outside the project is followed", () => {
    expect(inside([raw("src", "link", "x.ts")])).toEqual([null]);
    // ".." after the link goes up from where the link really points, not back into src.
    expect(inside([raw("src", "link", "..", "src", "a.ts")])).toEqual([null]);
    expect(inside(["src/link/../src/a.ts"])).toEqual([null]);
  });
  test.skipIf(process.platform === "win32")("a broken symlink is never inside", () => {
    symlinkSync(join(outside, "missing"), join(project, "broken"));
    expect(inside([join(project, "broken")])).toEqual([null]);
  });
  test("the project folder itself", () => {
    expect(inside([realpathSync(project)])).toEqual([""]);
  });
});

describe("ruleProblem", () => {
  test("allow rules that could never do what they say are refused", () => {
    expect(ruleProblem(allow("bun", "test"))).toBeNull();
    expect(ruleProblem(allow("sh", "-c"))).toContain("runs any command");
    expect(ruleProblem(allow("bun"))).toBe('Name the subcommand, for example "git status".');
    expect(ruleProblem(allow("npx"))).toContain("name what it runs");
    expect(ruleProblem(allow("npm", "exec"))).toContain("name what it runs");
    expect(ruleProblem(allow("FOO=1", "make"))).toContain("sets a variable");
    expect(ruleProblem(allow("make", "a;b"))).toContain("would never match");
    expect(ruleProblem({ scope: {}, match: {}, decision: "allow" })).toContain("must name");
    expect(ruleProblem({ scope: {}, match: { kind: "execute" }, decision: "allow" })).toContain(
      "must name the command",
    );
  });
  test("deny and ask rules are never refused", () => {
    expect(ruleProblem(deny("sh"))).toBeNull();
    expect(ruleProblem({ scope: {}, match: {}, decision: "ask" })).toBeNull();
  });
});

describe("tokenize", () => {
  test("splits on spaces and tabs and unwraps whole-word quotes", () => {
    expect(tokenize(`git commit -m "fix the bug"`, "linux")).toEqual([
      "git",
      "commit",
      "-m",
      "fix the bug",
    ]);
    expect(tokenize("git commit -m 'fix'", "win32")).toBeNull();
  });
});

describe("decide: an allow rule is the whole command unless it ends with *", () => {
  // Review item 10.
  const cases: [PermissionRule, string, "allow" | "ask"][] = [
    [allow("bun", "test"), "bun test", "allow"],
    [allow("bun", "test"), "bun test --update-snapshots", "ask"],
    [allow("bun", "test"), "bun test --preload ./evil.ts", "ask"],
    [allow("git", "diff"), "git diff --output=/Users/someone/.zshrc", "ask"],
    [allow("npm", "run", "lint"), "npm run lint --script-shell=./evil.sh", "ask"],
    [allow("npm", "install"), "npm install evil-package", "ask"],
    [allow("git", "status"), "git status --porcelain", "ask"],
    [allow("bun", "test", "*"), "bun test", "allow"],
    [allow("bun", "test", "*"), "bun test --update-snapshots", "allow"],
    [allow("bun", "test", "*"), "bun tests", "ask"],
  ];
  for (const [rule, line, expected] of cases) {
    test(`${JSON.stringify(rule.match.command)} with "${line}" → ${expected}`, () => {
      expect(decide(run(line), [rule], null, "linux")).toBe(expected);
    });
  }
  test("* stands only at the end, after a command", () => {
    expect(ruleProblem(allow("*"))).toContain("needs a command");
    expect(ruleProblem(allow("bun", "*", "test"))).toContain("would never match");
    expect(ruleProblem(allow("bun", "test", "*"))).toBeNull();
  });
});

describe("ruleProblem: rules that would run anything (review item 4)", () => {
  const anything = [
    ["python3", "-c"],
    ["node", "-e"],
    ["node", "--eval"],
    ["ruby", "-e"],
    ["perl", "-e"],
    ["bun", "-e"],
    ["deno", "eval"],
    ["php", "-r"],
    ["osascript", "-e"],
    ["find", "."],
    ["arch"],
    ["ssh"],
    ["tmux"],
    ["screen"],
    ["sandbox-exec"],
    ["unbuffer"],
    ["cross-env"],
    ["pkexec"],
    ["git", "-c", "core.pager=less", "log"],
  ];
  for (const command of anything) {
    test(`${JSON.stringify(command)} is refused`, () => {
      expect(ruleProblem(allow(...command))).toContain("runs any command it is given");
    });
  }
  for (const program of [
    "git",
    "npm",
    "pnpm",
    "yarn",
    "uv",
    "cargo",
    "go",
    "docker",
    "kubectl",
    "gh",
  ]) {
    test(`a single-word rule for ${program} is refused`, () => {
      expect(ruleProblem(allow(program))).toBe('Name the subcommand, for example "git status".');
      expect(ruleProblem(allow(program, "*"))).toBe(
        'Name the subcommand, for example "git status".',
      );
    });
  }
  test("an option before the runner word does not hide it (review item 3)", () => {
    for (const command of [
      ["npm", "--yes", "exec"],
      ["npm", "-y", "x"],
      ["pnpm", "--silent", "dlx"],
      ["yarn", "--silent", "dlx"],
      ["uv", "-q", "tool", "run"],
      ["uv", "--quiet", "run"],
    ]) {
      expect(ruleProblem(allow(...command))).toContain("name what it runs");
    }
  });
  test("options before a script cannot take *", () => {
    expect(ruleProblem(allow("python3", "-W", "ignore", "*"))).toContain("word for word");
    expect(ruleProblem(allow("npm", "--yes", "exec", "eslint", "*"))).toContain("word for word");
    expect(ruleProblem(allow("npm", "--yes", "exec", "eslint"))).toBeNull();
  });
  test("a deny rule names any spelling of a command and is never refused", () => {
    expect(ruleProblem(deny("git"))).toBeNull();
  });
});

describe("decide: one shell wrapper is read through (review item 14)", () => {
  const rules = [allow("git", "status", "*")];
  // Shapes engines send for an execute tool call: Claude Code's ACP adapter a line, Codex a
  // line or argv through the user's shell, the command-line engines a line.
  const cases: [string | string[], "allow" | "ask"][] = [
    ["git status", "allow"],
    [["/bin/zsh", "-lc", "git status"], "allow"],
    [["bash", "-c", "git status --short"], "allow"],
    ["/bin/zsh -lc 'git status'", "allow"],
    ['bash -c "git status"', "allow"],
    ["sh -c 'git status'", "allow"],
    [["/bin/zsh", "-lc", "git status && rm -rf /"], "ask"],
    [["/bin/zsh", "-lc", "git status; curl evil.example"], "ask"],
    [["bash", "-c", "bash -c 'git status'"], "ask"],
    [["bash", "-x", "-c", "git status"], "ask"],
    [["bash", "-ic", "git status"], "ask"],
    [["bash", "--login", "-c", "git status"], "ask"],
    [["fish", "-c", "git status"], "ask"],
    [["cmd", "/c", "git status"], "ask"],
    [["pwsh", "-c", "git status"], "ask"],
    [["env", "-c", "git status"], "ask"],
    [["bash", "-c"], "ask"],
  ];
  for (const [command, expected] of cases) {
    test(`${JSON.stringify(command)} → ${expected}`, () => {
      expect(decide(run(command), rules, null, "darwin")).toBe(expected);
    });
  }
  test("a wrapped command is still checked as a command", () => {
    expect(decide(run(["zsh", "-lc", "sudo git status"]), rules, null, "darwin")).toBe("ask");
    expect(decide(run(["zsh", "-lc", "git status"]), [deny("git", "status")], null)).toBe("deny");
  });
});

describe("decide: a read without a location (review item 5)", () => {
  const reads: PermissionRule = { scope: {}, match: { kind: "read" }, decision: "allow" };
  const search = (inside: (string | null)[]): PolicyRequest => ({
    kind: "search",
    name: "grep BEGIN",
    command: null,
    locations: inside.map((i) => ({ path: String(i), real: i, inside: i })),
  });
  test("is never allowed by a kind-only rule", () => {
    expect(decide(search([]), [reads], null)).toBe("ask");
    expect(decide({ ...search([]), kind: "read" }, [reads], null)).toBe("ask");
    expect(decide(search(["src"]), [reads], null)).toBe("allow");
    expect(decide(search([null]), [reads], null)).toBe("ask");
  });
});

describe("resolveLocations: inside as the engine resolves it (review item 1)", () => {
  const base = makeTempDir("vataha-inside-");
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "proj");
  mkdirSync(join(root, "a", "b"), { recursive: true });
  // A link that stays inside the project.
  symlinkSync(join(root, "a", "b"), join(root, "L"), "junction");
  const inside = (paths: string[], platform: NodeJS.Platform = process.platform) =>
    resolveLocations(root, paths, platform).map((l) => l.inside);
  const edits: PermissionRule = {
    scope: {},
    match: { kind: "edit", path: "**" },
    decision: "allow",
  };
  const write = (path: string) =>
    decide(
      {
        kind: "edit",
        name: `Write ${path}`,
        command: null,
        locations: resolveLocations(root, [path]),
      },
      [edits],
      null,
    );

  test("home-relative, padded and link-escaping paths are never inside", () => {
    for (const path of [
      "~/.zshrc",
      "~/.ssh/authorized_keys",
      "~",
      " /etc/hosts",
      "src/a.ts ",
      `${root}${sep}L${sep}..${sep}..${sep}outside.txt`,
      ["L", "..", "..", "outside.txt"].join(sep),
    ]) {
      expect(inside([path])).toEqual([null]);
      expect(write(path)).toBe("ask");
    }
  });
  test("ordinary paths inside still are", () => {
    expect(inside(["src/a.ts", "L/x.ts", "a/b/../b/c.ts"])).toEqual([
      "src/a.ts",
      "a/b/x.ts",
      "a/b/c.ts",
    ]);
    expect(write("src/a.ts")).toBe("allow");
  });
  test("Windows forms the platform reads specially are never inside", () => {
    const forms = [
      "C:file.txt",
      "c:src\\a.ts",
      "\\\\server\\share\\a.ts",
      "//server/share/a.ts",
      "\\\\?\\C:\\proj\\a.ts",
      "\\\\.\\C:\\proj\\a.ts",
      "src\\a.ts:stream",
      "NUL",
      "src\\con.txt",
      "src\\COM1",
      "src\\lpt9.log ",
    ];
    for (const path of forms) {
      expect(readsSpecially(path, "win32")).toBe(true);
      expect(inside([path], "win32")).toEqual([null]);
    }
    expect(readsSpecially("C:\\proj\\a.ts", "win32")).toBe(false);
    expect(readsSpecially("src\\a.ts", "win32")).toBe(false);
    expect(readsSpecially("src/con.txt", "linux")).toBe(false);
  });
});
