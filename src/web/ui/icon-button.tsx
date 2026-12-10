import type * as React from "react";
import { cn } from "@/lib/utils";
import { Button, type ButtonProps } from "@/ui/button";
import { Kbd } from "@/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

type IconButtonProps = Omit<ButtonProps, "aria-label" | "size" | "disabled"> & {
  /** What the button does, read by screen readers and shown in the tooltip. Required. */
  label: string;
  /** Shortcut shown in the tooltip, e.g. "⌘K". */
  shortcut?: string;
  size?: "icon" | "icon-sm" | "icon-lg";
  /**
   * Why the button cannot be used right now. Setting it disables the button but keeps it
   * focusable, so the tooltip can say why (DESIGN.md: a disabled control says why).
   */
  disabledReason?: string;
  /** The icon. */
  children: React.ReactNode;
};

/** The only way to render an icon-only button: the type requires a label for its tooltip. */
function IconButton({
  label,
  shortcut,
  size = "icon",
  variant = "ghost",
  disabledReason,
  className,
  onClick,
  ...props
}: IconButtonProps) {
  const disabled = disabledReason !== undefined;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={variant}
          size={size}
          aria-label={label}
          aria-disabled={disabled || undefined}
          className={cn(
            "text-muted-foreground hover:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent",
            className,
          )}
          onClick={(event) => {
            if (disabled) {
              event.preventDefault();
              return;
            }
            onClick?.(event);
          }}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent>
        {disabledReason ?? label}
        {shortcut && !disabled && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

export { IconButton, type IconButtonProps };
