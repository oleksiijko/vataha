import type { DroppedLines, Landing } from "@shared/contracts";
import { CHECK_OUTPUT_TAIL_BYTES } from "@shared/limits";
import { Link } from "react-router";
import type { useLandings } from "@/lib/assemblies";
import { describeFailure } from "@/lib/failure";
import { relativeTime, useNow } from "@/lib/time";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { InlineCode } from "@/ui/inline-code";
import { Truncated } from "@/ui/layout";
import { ListSkeleton } from "@/ui/states";
import { LANDING_STATUS } from "./model";

export function LandingLog({
  query,
  baseBranch,
}: {
  query: ReturnType<typeof useLandings>;
  baseBranch: string;
}) {
  return (
    <section aria-labelledby="landing-log" className="min-w-0">
      <h2 id="landing-log" className="mb-3 text-title-sm">
        Landing log
      </h2>
      {query.isPending && <ListSkeleton rows={3} />}
      {query.error && (
        <div role="alert" className="grid gap-2 text-ui">
          <FailureMessage failure={describeFailure(query.error)} />
          <Button variant="outline" className="w-fit" onClick={() => void query.refetch()}>
            Read the log again
          </Button>
        </div>
      )}
      {query.data?.landings.length === 0 && (
        <p className="py-4 text-ui text-muted-foreground">
          No landings yet. Completed parts land here.
        </p>
      )}
      <ol className="grid gap-4 border-l border-border pl-4">
        {query.data?.landings.map((landing) => (
          <LandingEntry key={landing.id} landing={landing} baseBranch={baseBranch} />
        ))}
      </ol>
      {query.older.error && (
        <div role="alert" className="mt-3 text-ui text-danger-foreground">
          <FailureMessage failure={describeFailure(query.older.error)} />
        </div>
      )}
      {query.data?.hasMore && (
        <Button
          variant="outline"
          className="mt-4"
          disabled={query.older.isPending}
          onClick={() => query.older.mutate()}
        >
          {query.older.isPending ? "Loading earlier landings…" : "Load earlier landings"}
        </Button>
      )}
    </section>
  );
}

function LandingEntry({ landing, baseBranch }: { landing: Landing; baseBranch: string }) {
  const now = useNow(30_000);
  const status = LANDING_STATUS[landing.status];
  const title = landing.kind === "base" ? `Update from ${baseBranch}` : landing.partTitle;
  return (
    <li className="relative grid min-w-0 gap-2 text-ui" data-testid={`landing-${landing.id}`}>
      <span
        aria-hidden
        className="absolute -left-5 top-1.5 size-2 rounded-full border border-border bg-surface"
      />
      <div className="flex flex-wrap items-center gap-2">
        {landing.partId ? (
          <Link
            to={`/tasks/${landing.partId}`}
            className="min-w-0 max-w-full font-medium hover:underline"
          >
            <Truncated>{title}</Truncated>
          </Link>
        ) : (
          <Truncated className="min-w-0 font-medium">{title}</Truncated>
        )}
        <Badge variant={status.tone}>{status.label}</Badge>
        <span className="text-meta text-muted-foreground">
          {relativeTime(landing.endedAt ?? landing.startedAt ?? landing.createdAt, now)}
        </span>
      </div>
      {landing.detail && (
        <p className="min-w-0 break-words">
          <InlineCode text={landing.detail} copy />
        </p>
      )}
      {landing.files.length > 0 && <FileList title="Files" files={landing.files} />}
      {landing.conflictFiles.length > 0 && (
        <FileList title="Conflict files" files={landing.conflictFiles} />
      )}
      {(landing.droppedLines.length > 0 || landing.droppedLinesTruncated) && (
        <details>
          <summary className="w-fit cursor-pointer text-meta">Dropped lines</summary>
          <DroppedCode entries={landing.droppedLines} />
          {landing.droppedLinesTruncated && (
            <p className="text-meta text-muted-foreground">
              {landing.droppedLinesOmitted} dropped lines are not shown.
            </p>
          )}
        </details>
      )}
      {landing.checkTail && (
        <details>
          <summary className="w-fit cursor-pointer text-meta">Check output</summary>
          <CheckTail text={landing.checkTail} />
        </details>
      )}
    </li>
  );
}

function FileList({ title, files }: { title: string; files: string[] }) {
  return (
    <details className="text-meta">
      <summary className="w-fit cursor-pointer">
        {title} · {files.length}
      </summary>
      <ul className="mt-1 grid max-h-40 gap-1 overflow-y-auto font-mono text-mono">
        {files.map((file) => (
          <li key={file} className="break-all">
            {file}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The core caps output; this also bounds a mismatched core's rendering. */
export function CheckTail({ text }: { text: string }) {
  const bytes = new TextEncoder().encode(text);
  const capped = bytes.byteLength > CHECK_OUTPUT_TAIL_BYTES;
  const tail = capped ? new TextDecoder().decode(bytes.slice(-CHECK_OUTPUT_TAIL_BYTES)) : text;
  return (
    <div className="mt-2 min-w-0">
      {capped && (
        <p className="text-meta text-muted-foreground">
          Last {CHECK_OUTPUT_TAIL_BYTES.toLocaleString()} bytes
        </p>
      )}
      <pre className="max-h-48 overflow-auto rounded-md bg-surface-2 p-3 font-mono text-mono whitespace-pre-wrap break-words">
        {tail}
      </pre>
    </div>
  );
}

export function DroppedCode({ entries }: { entries: DroppedLines[] }) {
  return (
    <div className="mt-2 grid min-w-0 gap-3">
      {entries.map((entry, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: immutable dropped hunks can share a path
        <div key={`${entry.path}-${index}`} className="min-w-0">
          <div className="text-meta break-words">
            <code className="font-mono">{entry.path}</code> ·{" "}
            {entry.landedBy ? (
              <>
                Landed by{" "}
                {entry.landedBy.taskId ? (
                  <Link className="underline" to={`/tasks/${entry.landedBy.taskId}`}>
                    <bdi>{entry.landedBy.title}</bdi>
                  </Link>
                ) : (
                  <bdi>{entry.landedBy.title}</bdi>
                )}
              </>
            ) : (
              "The part that landed these lines is unknown"
            )}
          </div>
          <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-danger-tint p-2 font-mono text-mono text-danger-foreground whitespace-pre-wrap break-words">
            {entry.lines.join("\n")}
          </pre>
        </div>
      ))}
    </div>
  );
}
