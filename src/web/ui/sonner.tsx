import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useTheme } from "@/lib/theme";

/**
 * Toasts, bottom right. Call `toast(...)` from "sonner". DESIGN.md: a toast appears only
 * when the user is on another screen; clicking it lands on the exact request (pass an
 * `action` that navigates).
 */
function Toaster(props: ToasterProps) {
  const { resolved } = useTheme();
  return (
    <Sonner
      theme={resolved}
      position="bottom-right"
      gap={8}
      icons={{
        success: <CircleCheckIcon className="size-4 stroke-[1.5] text-success" />,
        info: <InfoIcon className="size-4 stroke-[1.5] text-info" />,
        warning: <TriangleAlertIcon className="size-4 stroke-[1.5] text-warning" />,
        error: <OctagonXIcon className="size-4 stroke-[1.5] text-danger" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-[356px] items-start gap-2.5 rounded-xl border border-border bg-popover p-3 text-ui text-popover-foreground shadow-popover",
          icon: "mt-0.5 flex size-4 shrink-0",
          content: "flex min-w-0 flex-1 flex-col gap-0.5",
          title: "font-medium",
          description: "text-meta text-muted-foreground",
          actionButton:
            "h-7 shrink-0 cursor-pointer rounded-md bg-primary px-2.5 font-medium text-ui text-primary-foreground hover:bg-primary/85",
          cancelButton:
            "h-7 shrink-0 cursor-pointer rounded-md px-2.5 font-medium text-ui text-muted-foreground hover:bg-accent",
        },
      }}
      {...props}
    />
  );
}

export { Toaster };
