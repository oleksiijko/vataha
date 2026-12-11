import { XIcon } from "lucide-react";
import { Dialog as SheetPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { IconButton } from "@/ui/icon-button";
import { backdrop, useReturnFocus } from "@/ui/layer";

/** A panel that slides in from an edge (180 ms, ease-panel): editors and inspectors. */
const Sheet = SheetPrimitive.Root;
const SheetTrigger = SheetPrimitive.Trigger;
const SheetClose = SheetPrimitive.Close;

const sideClass = {
  right:
    "inset-y-2 right-2 w-[420px] max-w-[calc(100%-1rem)] data-open:slide-in-from-right-8 data-closed:slide-out-to-right-8",
  left: "inset-y-2 left-2 w-[420px] max-w-[calc(100%-1rem)] data-open:slide-in-from-left-8 data-closed:slide-out-to-left-8",
} as const;

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: keyof typeof sideClass;
  showCloseButton?: boolean;
}) {
  const returnFocus = useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus });
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Overlay className={backdrop} />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        {...returnFocus}
        className={cn(
          "fixed z-50 flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-popover p-5 text-ui text-popover-foreground shadow-dialog outline-none duration-180 ease-panel data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          sideClass[side],
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close asChild>
            <IconButton
              label="Close"
              shortcut="Esc"
              size="icon-sm"
              className="absolute top-3 right-3"
            >
              <XIcon />
            </IconButton>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-1 pr-8 [overflow-wrap:anywhere]", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("mt-auto flex min-w-0 flex-wrap justify-end gap-2", className)} {...props} />
  );
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return <SheetPrimitive.Title className={cn("text-title-sm", className)} {...props} />;
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
};
