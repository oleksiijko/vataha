import type { Attention, TaskStatus } from "@shared/contracts";
import type * as React from "react";
import { quietLabel, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Truncated } from "@/ui/layout";

/**
 * The status language of DESIGN.md section 3, in one place. Every surface (board, sidebar,
 * inbox, rooms, flows) renders a task's state through these.
 */

const NEEDS_YOU_LABEL: Record<Attention["kind"], string> = {
  permission: "Needs an answer",
  question: "Needs an answer",
  gate: "Waiting for approval",
  failed: "Failed",
  interrupted: "Interrupted",
  room_paused: "Room paused",
  budget: "Budget reached",
  landing: "Integration needs you",
};

const STATUS_LABEL: Record<Exclude<TaskStatus, "needs_you">, string> = {
  todo: "To do",
  working: "Working",
  review: "Review",
  done: "Done",
};

/** The words for a status. `needs_you` is never a bare word: it says what is needed. */
export function statusLabel(status: TaskStatus, attention?: Attention | null): string {
  if (status === "needs_you") return NEEDS_YOU_LABEL[attention?.kind ?? "question"];
  return STATUS_LABEL[status];
}

type StatusGlyphProps = {
  status: TaskStatus;
  /** 16 px in navigation and rows, 14 px in meta lines and chips. */
  size?: 14 | 16;
  /** Renders the label next to the glyph; otherwise the label is only read out. */
  withLabel?: boolean;
  attention?: Attention | null;
  className?: string;
};

/**
 * todo: hollow circle (muted) · working: pulsing dot (info) · needs_you: filled dot
 * (warning; pair the row with `needsYouEdge`) · review: half-filled circle (ink) ·
 * done: check (success).
 */
export function StatusGlyph({
  status,
  size = 16,
  withLabel = false,
  attention,
  className,
}: StatusGlyphProps) {
  const label = statusLabel(status, attention);
  const glyph = (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden
      className={cn("shrink-0", GLYPH_TONE[status])}
    >
      {GLYPH[status]}
    </svg>
  );
  if (!withLabel) {
    return (
      <span data-status={status} className={cn("inline-flex", className)}>
        {glyph}
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return (
    <span
      data-status={status}
      className={cn("inline-flex items-center gap-1.5 text-ui", LABEL_TONE[status], className)}
    >
      {glyph}
      {label}
    </span>
  );
}

const GLYPH_TONE: Record<TaskStatus, string> = {
  todo: "text-muted-foreground",
  working: "text-info",
  needs_you: "text-warning",
  review: "text-foreground",
  done: "text-success",
};

const LABEL_TONE: Record<TaskStatus, string> = {
  todo: "text-muted-foreground",
  working: "text-info-foreground",
  needs_you: "text-warning-foreground",
  review: "text-foreground",
  done: "text-success-foreground",
};

const GLYPH: Record<TaskStatus, React.ReactNode> = {
  todo: <circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  working: <circle cx="8" cy="8" r="4" fill="currentColor" className="animate-status-pulse" />,
  needs_you: <circle cx="8" cy="8" r="4.5" fill="currentColor" />,
  review: (
    <>
      <circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />
    </>
  ),
  done: (
    <>
      <circle cx="8" cy="8" r="6" fill="currentColor" />
      <path
        d="M5.4 8.2 7.2 10l3.4-3.6"
        fill="none"
        stroke="var(--surface)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
};

/**
 * The 2 px warning edge of a row or card that needs the user, pulsing every 2 s. Add to a
 * positioned container: `<div className={cn("relative", needsYouEdge)}>`.
 */
export const needsYouEdge =
  "before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:rounded-full before:bg-warning before:animate-attention-pulse";

type LiveLineProps = {
  /** The task's `activity`. */
  text: string | null;
  /** When the core last reported anything for this task (e.g. `task.activityAt`). */
  lastEventAt: number;
  className?: string;
};

/**
 * What a working agent is doing, in one muted line. After 60 s without an event it says
 * "quiet for 1m" (then 2m, 5m…) instead, so a stalled agent never looks alive.
 */
export function LiveLine({ text, lastEventAt, className }: LiveLineProps) {
  const now = useNow(10_000);
  const quiet = quietLabel(lastEventAt, now);
  return (
    <Truncated
      data-quiet={quiet ? "" : undefined}
      className={cn("min-w-0 text-meta text-muted-foreground", className)}
    >
      {quiet ?? text ?? "Working"}
    </Truncated>
  );
}
