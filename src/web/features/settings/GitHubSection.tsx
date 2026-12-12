import { type GitHubAuth, githubTokenInputSchema } from "@shared/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { InlineCode } from "@/ui/inline-code";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { Callout, SectionHeader, SettingGroup, SettingRow } from "./parts";
import { SETTINGS_SECTIONS } from "./sections";

const SECTION = SETTINGS_SECTIONS[4];
const GITHUB_KEY = ["github"] as const;

/** Where the next GitHub call takes its token from, in words. */
const SOURCE_WORDS: Record<NonNullable<GitHubAuth["source"]> | "none", string> = {
  gh: "Using gh's sign-in",
  saved: "Using a saved token",
  none: "Not signed in",
};

/**
 * GitHub: where Vataha's token comes from (gh's sign-in first, else a saved one) and a
 * write-only token field. No route returns the token, so the field never shows it back.
 */
export function GitHubSection() {
  const auth = useQuery({
    queryKey: GITHUB_KEY,
    queryFn: ({ signal }) => api.github.auth(signal),
    // No live frame carries it, and `gh auth login` happens outside the app.
    refetchOnMount: "always",
  });

  return (
    <section aria-labelledby="settings-github">
      <SectionHeader
        id="settings-github"
        title={SECTION.label}
        description={SECTION.description}
        help={
          <Hint label="About GitHub tokens">
            A fine-grained token needs Pull requests: Read and write, and Contents: Read, on your
            repositories. Pushing uses git's own sign-in, not this token.
          </Hint>
        }
      />
      {auth.isLoading ? (
        <SettingGroup role="status" aria-label="Loading GitHub sign-in">
          <div className="grid gap-2 py-4">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        </SettingGroup>
      ) : auth.error || !auth.data ? (
        <Callout tone="danger" role="alert">
          <p className="font-medium">GitHub sign-in could not be read</p>
          <FailureMessage failure={describeFailure(auth.error)} />
          <div>
            <Button variant="outline" size="sm" onClick={() => void auth.refetch()}>
              Try again
            </Button>
          </div>
        </Callout>
      ) : (
        <SettingGroup>
          <SignInRow auth={auth.data} />
          <TokenRow auth={auth.data} />
        </SettingGroup>
      )}
      <p className="mt-3 text-meta text-muted-foreground">
        When origin is a fork, the pull request opens inside the fork.
      </p>
    </section>
  );
}

function SignInRow({ auth }: { auth: GitHubAuth }) {
  const description =
    auth.source === "gh"
      ? "The GitHub CLI's sign-in comes first."
      : auth.source === "saved"
        ? auth.ghInstalled
          ? "gh is not signed in, so the saved token is used."
          : "The GitHub CLI is not installed, so the saved token is used."
        : auth.ghInstalled
          ? "Run `gh auth login`, or save a token below."
          : "Save a token below, or install the GitHub CLI and run `gh auth login`.";
  return (
    <SettingRow
      label="Sign-in"
      description={
        <p className="min-w-0 break-words text-meta leading-4">
          <InlineCode text={description} copy />
        </p>
      }
    >
      <span data-testid="github-source" className="flex items-center gap-1.5 text-ui">
        {auth.source && <CheckIcon aria-hidden className="size-4 text-success" />}
        {SOURCE_WORDS[auth.source ?? "none"]}
      </span>
    </SettingRow>
  );
}

function TokenRow({ auth }: { auth: GitHubAuth }) {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState("");
  const [confirming, setConfirming] = useState(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setOutcome("");
    const parsed = githubTokenInputSchema.safeParse({ token: value });
    if (!parsed.success) {
      setProblem(
        value.trim() === ""
          ? "Paste a token first."
          : (parsed.error.issues[0]?.message ?? "Not a token."),
      );
      input.current?.focus();
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      client.setQueryData(GITHUB_KEY, await api.github.saveToken(parsed.data));
      // Write-only: the field empties and the token is never shown again.
      setValue("");
      setOutcome("Token saved.");
    } catch (error) {
      setProblem(describeFailure(error).message);
      input.current?.focus();
    } finally {
      setSaving(false);
    }
  };

  const forget = async () => {
    await api.github.forgetToken();
    setOutcome("Token forgotten.");
    await client.invalidateQueries({ queryKey: GITHUB_KEY });
  };

  const problemId = "github-token-problem";
  return (
    <SettingRow
      label={<label htmlFor="github-token">Token</label>}
      description={
        auth.saved
          ? auth.source === "gh"
            ? "A token is saved; gh's sign-in is used before it."
            : "A token is saved. It is never shown again."
          : "Write-only: once saved, it is never shown again."
      }
      below={
        <>
          {problem && (
            <p id={problemId} role="alert" className="text-meta text-danger-foreground">
              {problem}
            </p>
          )}
          <p role="status" className="sr-only">
            {outcome}
          </p>
        </>
      }
    >
      <form
        className="flex min-w-0 flex-wrap items-center gap-2"
        data-testid="github-token-form"
        onSubmit={save}
        noValidate
      >
        <Input
          ref={input}
          id="github-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={auth.saved ? "Paste a new token" : "github_pat_…"}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          className="w-full font-mono text-mono sm:w-56"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setProblem(null);
          }}
        />
        <Button type="submit" variant="outline" aria-disabled={saving || undefined}>
          {saving ? "Saving…" : auth.saved ? "Replace" : "Save"}
        </Button>
        {auth.saved && (
          <Button type="button" variant="ghost" onClick={() => setConfirming(true)}>
            Forget
          </Button>
        )}
      </form>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Forget the saved token?"
        confirmLabel="Forget token"
        onConfirm={forget}
        onFocusLost={() => {
          input.current?.focus();
          return true;
        }}
      >
        <p>
          Vataha deletes it. Pull requests then need gh's sign-in or a new token; nothing on GitHub
          changes.
        </p>
      </ConfirmDialog>
    </SettingRow>
  );
}
