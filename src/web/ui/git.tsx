import type { Task, TaskGitState } from "@shared/contracts";
import {
  CircleDashed,
  CloudUpload,
  FilePen,
  GitCommitHorizontal,
  GitCompareArrows,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  type LucideIcon,
} from "lucide-react";
import { gitBadge } from "@/lib/git";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const ICON: Record<TaskGitState, LucideIcon> = {
  no_changes: CircleDashed,
  uncommitted: FilePen,
  committed: GitCommitHorizontal,
  diverged: GitCompareArrows,
  pushed: CloudUpload,
  pr_open: GitPullRequest,
  pr_merged: GitMerge,
  pr_closed: GitPullRequestClosed,
};

/** The glyph for a git state (decorative: the words next to it say it). */
export function GitStateIcon({ state, className }: { state: TaskGitState; className?: string }) {
  const Icon = ICON[state];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0 stroke-[1.5]", className)} />;
}

/**
 * The board card's git chip (committed, pushed, PR open, merged, diverged), its words in a
 * tooltip; a screen reader hears the words, not the short label.
 */
export function GitChip({ task }: { task: Pick<Task, "git" | "pullRequest"> }) {
  const badge = gitBadge(task);
  if (!badge || !task.git) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant={badge.tone} data-testid="git-chip" data-git-state={task.git.state}>
          <GitStateIcon state={task.git.state} />
          <span aria-hidden>{badge.label}</span>
          <span className="sr-only">{badge.words}</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{badge.words}</TooltipContent>
    </Tooltip>
  );
}
