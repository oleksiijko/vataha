import type * as React from "react";
import { cn } from "@/lib/utils";

/** A key or chord, e.g. `<Kbd>⌘K</Kbd>`. Radius 4, mono-free so symbols line up with text. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border bg-surface-2 px-1 font-sans font-medium text-meta text-muted-foreground select-none",
        className,
      )}
      {...props}
    />
  );
}

export { Kbd };
