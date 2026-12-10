import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Small chips (radius 4). Neutral by default; a status tone only for a state the core
 * reported (DESIGN.md: colour is status). Text uses the AA-safe `-foreground` shades.
 */
const badgeVariants = cva(
  "inline-flex h-5 w-fit shrink-0 items-center gap-1 overflow-hidden rounded-sm border px-1.5 font-medium text-meta whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3.5 [&>svg]:stroke-[1.5]",
  {
    variants: {
      variant: {
        default: "border-border bg-surface-2 text-foreground",
        outline: "border-border text-muted-foreground",
        success: "border-transparent bg-success-tint text-success-foreground",
        warning: "border-transparent bg-warning-tint text-warning-foreground",
        info: "border-transparent bg-info-tint text-info-foreground",
        danger: "border-transparent bg-danger-tint text-danger-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";
  return (
    <Comp
      data-slot="badge"
      data-variant={variant ?? "default"}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
