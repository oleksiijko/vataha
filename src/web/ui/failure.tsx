import { toast } from "sonner";
import { describeFailure, type Failure } from "@/lib/failure";
import { cn } from "@/lib/utils";
import { InlineCode } from "@/ui/inline-code";

/**
 * A failure's sentence, with the raw text behind "Details" when there is any. With
 * `commands`, each `command` in the sentence is code with a copy button (see InlineCode).
 */
export function FailureMessage({
  failure,
  commands = true,
  className,
}: {
  failure: Failure;
  commands?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1", className)}>
      <span className="min-w-0 break-words">
        {commands ? <InlineCode text={failure.message} copy /> : failure.message}
      </span>
      {failure.details && (
        <details className="text-meta text-muted-foreground">
          <summary className="w-fit cursor-pointer select-none">Details</summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-mono whitespace-pre-wrap break-words">
            {failure.details}
          </pre>
        </details>
      )}
    </div>
  );
}

/** A toast for an action that failed: what was tried, then why in the user's words. */
export function toastFailure(title: string, error: unknown): void {
  toast.error(title, { description: <FailureMessage failure={describeFailure(error)} /> });
}
