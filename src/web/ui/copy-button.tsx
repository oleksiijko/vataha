import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { IconButton, type IconButtonProps } from "@/ui/icon-button";

type CopyButtonProps = Omit<IconButtonProps, "children" | "onClick" | "label"> & {
  /** What is copied. */
  text: string;
  /** e.g. "Copy code", "Copy path". */
  label: string;
};

/** Copies `text` to the clipboard; the icon turns into a check for a moment. */
export function CopyButton({ text, label, size = "icon-sm", ...props }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <IconButton
      {...props}
      size={size}
      label={copied ? "Copied" : label}
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () =>
            toast.error("Could not copy", { description: "The browser refused the clipboard." }),
        );
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </IconButton>
  );
}
