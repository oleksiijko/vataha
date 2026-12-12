import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * Sizes follow DESIGN.md density: `default` 32 px, `sm` 28 px, `lg` 36 px (dialogs).
 * Icon-only buttons go through `IconButton`, which requires a tooltip label.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-transparent font-medium text-ui whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-danger [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:stroke-[1.5] [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/85",
        outline: "border-border bg-surface text-foreground hover:bg-accent aria-expanded:bg-accent",
        secondary: "bg-surface-2 text-foreground hover:bg-accent aria-expanded:bg-accent",
        ghost:
          "text-foreground hover:bg-accent aria-expanded:bg-accent data-[state=open]:bg-accent",
        destructive: "bg-danger-tint text-danger-foreground hover:bg-danger/20",
        link: "h-auto! px-0! text-foreground underline-offset-4 hover:underline",
      },
      size: {
        default: "h-8 px-3",
        sm: "h-7 px-2.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 px-4",
        icon: "size-8",
        "icon-sm": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /**
     * Why the button cannot be used right now. Setting it disables the button but keeps it
     * focusable, and a tooltip says why (DESIGN.md: a disabled control says why).
     */
    disabledReason?: string;
  };

function Button({
  className,
  variant,
  size,
  asChild = false,
  type,
  disabledReason,
  onClick,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  const blocked = disabledReason !== undefined;
  const button = (
    <Comp
      data-slot="button"
      data-variant={variant ?? "default"}
      type={asChild ? undefined : (type ?? "button")}
      aria-disabled={blocked || undefined}
      className={cn(
        buttonVariants({ variant, size }),
        "aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
        className,
      )}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        // Also stops a submit button from submitting its form.
        if (blocked) {
          event.preventDefault();
          return;
        }
        // Safari does not focus clicked buttons. Dialog return and row removal
        // need the activating control recorded before its handler changes the UI.
        // Programmatic clicks leave focus to the action, which may reject them.
        if (event.isTrusted && !event.defaultPrevented) {
          event.currentTarget.focus({ preventScroll: true });
        }
        onClick?.(event);
      }}
      {...props}
    />
  );
  if (!blocked) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

export { Button, type ButtonProps, buttonVariants };
