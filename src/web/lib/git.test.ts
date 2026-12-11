import { describe, expect, test } from "bun:test";
import type { PullRequest, Task, TaskGit } from "@shared/contracts";
import { codeSpan, forcePushCommand } from "@shared/pull-request";
import { codeSpans } from "@/ui/inline-code";
import { divergedSentence, gitActions, gitBadge, gitNote, gitStatusLine } from "./git";

const GITHUB = { host: "github.com", provider: "github" } as const;

function git(patch: Partial<TaskGit> = {}): TaskGit {
  return {
    state: "committed",
    uncommitted: 0,
    unpushed: 1,
    behind: 0,
    pushed: false,
    remote: GITHUB,
    ...patch,
  };
}

const pr = (state: PullRequest["state"], number = 12): PullRequest => ({
  provider: "github",
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  repo: "acme/widgets",
  base: "main",
  title: "Add pagination",
  state,
});

type GitTask = Pick<Task, "git" | "pullRequest" | "branch" | "status" | "archivedAt">;
const task = (patch: Partial<GitTask> = {}): GitTask => ({
  git: git(),
  pullRequest: null,
  branch: "vataha/add-pagination",
  status: "review",
  archivedAt: null,
  ...patch,
});

describe("gitStatusLine", () => {
  test("says each state in words", () => {
    expect(gitStatusLine(task({ git: null }))).toBeNull();
    expect(gitStatusLine(task({ git: git({ state: "no_changes", unpushed: 0 }) }))).toBe(
      "No changes",
    );
    expect(gitStatusLine(task({ git: git({ state: "uncommitted", uncommitted: 1 }) }))).toBe(
      "Uncommitted changes (1 file)",
    );
    expect(gitStatusLine(task({ git: git({ state: "uncommitted", uncommitted: 3 }) }))).toBe(
      "Uncommitted changes (3 files)",
    );
    expect(gitStatusLine(task({ git: git({ unpushed: 2 }) }))).toBe("Committed (2 not pushed)");
    expect(gitStatusLine(task({ git: git({ state: "pushed", unpushed: 0 }) }))).toBe("Pushed");
    expect(gitStatusLine(task({ git: git({ state: "diverged", behind: 1 }) }))).toBe("Diverged");
    for (const state of ["open", "merged", "closed"] as const) {
      expect(
        gitStatusLine(task({ git: git({ state: `pr_${state}` }), pullRequest: pr(state) })),
      ).toBe(`PR #12 ${state}`);
    }
  });
});

describe("gitBadge", () => {
  test("shows only committed, pushed, an open or merged PR, and diverged", () => {
    expect(gitBadge(task({ git: git({ state: "uncommitted" }) }))).toBeNull();
    expect(gitBadge(task({ git: git({ state: "no_changes" }) }))).toBeNull();
    expect(gitBadge(task({ git: git({ state: "pr_closed" }), pullRequest: pr("closed") }))).toBe(
      null,
    );
    expect(gitBadge(task({ git: git({ unpushed: 2 }) }))).toEqual({
      label: "Committed",
      words: "Committed; 2 commits not pushed",
      tone: "default",
    });
    expect(gitBadge(task({ git: git({ state: "pushed" }) }))?.words).toBe("Pushed to GitHub");
    expect(gitBadge(task({ git: git({ state: "pushed", remote: null }) }))?.words).toBe(
      "Pushed to origin",
    );
    expect(gitBadge(task({ git: git({ state: "pr_open" }), pullRequest: pr("open") }))).toEqual({
      label: "PR #12",
      words: "Pull request #12 is open",
      tone: "default",
    });
    expect(
      gitBadge(task({ git: git({ state: "pr_merged" }), pullRequest: pr("merged") }))?.tone,
    ).toBe("success");
    expect(gitBadge(task({ git: git({ state: "diverged" }) }))?.tone).toBe("warning");
  });
});

describe("gitActions", () => {
  test("Commit comes first while files are changed", () => {
    expect(gitActions(task({ git: git({ state: "uncommitted", uncommitted: 2 }) }))).toEqual([
      "commit",
      "pullRequest",
      "push",
    ]);
    expect(
      gitActions(task({ git: git({ state: "uncommitted", uncommitted: 2, unpushed: 0 }) })),
    ).toEqual(["commit"]);
  });

  test("a pull request leads on GitHub; Push leads elsewhere", () => {
    expect(gitActions(task())).toEqual(["pullRequest", "push"]);
    expect(gitActions(task({ git: git({ state: "pushed", unpushed: 0, pushed: true }) }))).toEqual([
      "pullRequest",
    ]);
    const elsewhere = { host: "git.example.com", provider: null };
    expect(gitActions(task({ git: git({ remote: elsewhere }) }))).toEqual(["push"]);
    expect(gitActions(task({ git: git({ remote: null }) }))).toEqual([]);
  });

  test("an open PR takes pushes; a merged one offers Mark done", () => {
    const open = pr("open");
    expect(gitActions(task({ git: git({ unpushed: 1 }), pullRequest: open }))).toEqual(["push"]);
    expect(
      gitActions(
        task({ git: git({ state: "pr_open", unpushed: 0, pushed: true }), pullRequest: open }),
      ),
    ).toEqual([]);
    const merged = { git: git({ state: "pr_merged" as const, unpushed: 0, pushed: true }) };
    expect(gitActions(task({ ...merged, pullRequest: pr("merged") }))).toEqual(["markDone"]);
    expect(gitActions(task({ ...merged, pullRequest: pr("merged"), status: "done" }))).toEqual([]);
    expect(
      gitActions(
        task({
          ...merged,
          git: git({ state: "pr_closed", unpushed: 0, pushed: true }),
          pullRequest: pr("closed"),
        }),
      ),
    ).toEqual(["pullRequest"]);
  });

  test("a merged PR over a rewritten branch offers Mark done, not Push", () => {
    const merged = git({ state: "pr_merged", unpushed: 1, behind: 1, pushed: true });
    expect(gitActions(task({ git: merged, pullRequest: pr("merged") }))).toEqual(["markDone"]);
  });

  test("nothing for a diverged, archived, unread or branchless task", () => {
    expect(gitActions(task({ git: git({ state: "diverged", behind: 1 }) }))).toEqual([]);
    expect(gitActions(task({ archivedAt: 1 }))).toEqual([]);
    expect(gitActions(task({ git: null }))).toEqual([]);
    expect(gitActions(task({ branch: null }))).toEqual([]);
  });
});

describe("gitNote", () => {
  test("names what origin rules out, only when there is something to push", () => {
    expect(gitNote(task({ git: git({ remote: null }) }))).toBe(
      "The repository has no origin remote to push to.",
    );
    expect(
      gitNote(task({ git: git({ remote: { host: "git.example.com", provider: null } }) })),
    ).toBe("Pull requests for git.example.com are not offered yet.");
    expect(gitNote(task({ git: git({ remote: null, unpushed: 0 }) }))).toBeNull();
    expect(gitNote(task())).toBeNull();
  });
});

describe("the diverged command", () => {
  test("is the core's, quoted only when the branch needs it", () => {
    expect(forcePushCommand("vataha/add-pagination")).toBe(
      "git push --force-with-lease origin vataha/add-pagination",
    );
    expect(forcePushCommand("it's$(x)")).toBe(`git push --force-with-lease origin 'it'\\''s$(x)'`);
    expect(divergedSentence(task())).toEndWith(
      "yourself: `git push --force-with-lease origin vataha/add-pagination`",
    );
    expect(divergedSentence(task())).toStartWith("The branch on GitHub has commits");
  });

  test("a branch with backticks (a project's branch template allows them) stays one span", () => {
    const branch = "feat`x``y`/a-1";
    expect(codeSpans(divergedSentence(task({ branch })))[1]).toBe(forcePushCommand(branch));
    expect(codeSpan("a`b")).toBe("``a`b``");
    expect(codeSpan("`x")).toBe("`` `x ``");
    for (const text of ["plain", "a`b", "``x``", "`", "a ``` b"]) {
      expect([text, codeSpans(`see ${codeSpan(text)}.`)[1]]).toEqual([text, text]);
    }
  });
});
