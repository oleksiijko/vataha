import { CircleHelpIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

type HintProps = {
  /** At most three short sentences. */
  children: React.ReactNode;
  /** What the hint is about, read out for the `?` button, e.g. "About check commands". */
  label: string;
  /** Optional "Learn more" link target. */
  learnMoreHref?: string;
  className?: string;
};

/**
 * A 14 px `?` next to a section heading or a non-obvious setting that opens a short
 * explanation. Explanations are opt-in (DESIGN.md principle 3); never put one on every field.
 */
export function Hint({ children, label, learnMoreHref, className }: HintProps) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className={cn(
          "inline-flex shrink-0 cursor-pointer rounded-full text-muted-foreground transition-colors hover:text-foreground",
          className,
        )}
      >
        <CircleHelpIcon className="size-3.5 stroke-[1.5]" />
      </PopoverTrigger>
      <PopoverContent side="top" className="w-64 text-ui">
        <p>{children}</p>
        {learnMoreHref && (
          <a
            href={learnMoreHref}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-block font-medium text-foreground underline underline-offset-4"
          >
            Learn more
            <span className="sr-only"> ({label})</span>
          </a>
        )}
      </PopoverContent>
    </Popover>
  );
}

type TermProps = {
  /** The word as it appears in the sentence. */
  children: React.ReactNode;
  /** One sentence saying what the word means. */
  definition: string;
};

/** Vocabulary (engine, autonomy, room, block, check gate): a dotted underline with a tooltip. */
export function Term({ children, definition }: TermProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="cursor-help underline decoration-muted-foreground decoration-dotted underline-offset-4"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-60">{definition}</TooltipContent>
    </Tooltip>
  );
}
