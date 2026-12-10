import { ContextMenu as Menu } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { floatingSurface, menuItem, menuLabel, menuSeparator, menuShortcut } from "@/ui/layer";

/** Right-click menu with the same rows as DropdownMenu. */
const ContextMenu = Menu.Root;
const ContextMenuTrigger = Menu.Trigger;
const ContextMenuGroup = Menu.Group;

function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content
        data-slot="context-menu-content"
        className={cn(
          floatingSurface,
          "max-h-(--radix-context-menu-content-available-height) min-w-44 origin-(--radix-context-menu-content-transform-origin) overflow-y-auto p-1",
          className,
        )}
        {...props}
      />
    </Menu.Portal>
  );
}

function ContextMenuItem({
  className,
  variant,
  ...props
}: React.ComponentProps<typeof Menu.Item> & { variant?: "destructive" }) {
  return <Menu.Item data-variant={variant} className={cn(menuItem, className)} {...props} />;
}

function ContextMenuLabel({ className, ...props }: React.ComponentProps<typeof Menu.Label>) {
  return <Menu.Label className={cn(menuLabel, className)} {...props} />;
}

function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn(menuSeparator, className)} {...props} />;
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn(menuShortcut, className)} {...props} />;
}

export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
};
