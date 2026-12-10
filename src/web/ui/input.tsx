import type * as React from "react";
import { cn } from "@/lib/utils";

/** Shared by Input, Textarea and the Select trigger: border, focus ring, invalid and disabled. */
export const fieldClass =
  "w-full min-w-0 rounded-md border border-border bg-surface text-ui text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:bg-surface-2 disabled:opacity-60 aria-invalid:border-danger aria-invalid:focus-visible:ring-danger/25";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        fieldClass,
        "h-8 px-2.5 file:mr-2 file:h-6 file:border-0 file:bg-transparent file:font-medium file:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
