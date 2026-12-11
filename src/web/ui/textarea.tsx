import type * as React from "react";
import { type RefObject, useLayoutEffect } from "react";
import { cn } from "@/lib/utils";
import { fieldClass } from "@/ui/input";

/** Grows with its content (`field-sizing: content`) from a two-line minimum. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(fieldClass, "field-sizing-content min-h-16 px-2.5 py-1.5", className)}
      {...props}
    />
  );
}

export { Textarea };

/** Firefox does not implement field-sizing yet; CSS still caps the number of lines. */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, text: string): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: text triggers a measurement of the rendered value
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, text]);
}
