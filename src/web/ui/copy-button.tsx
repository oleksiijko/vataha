import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { IconButton } from "@/ui/icon-button";

type CopyButtonProps = {
  text: string;
  /** What is copied, e.g. "Copy the install command". */
  label: string;
  className?: string;
};

/** Copies `text`; the icon turns into a check for a moment, a refusal says so in a toast. */
export function CopyButton({ text, label, className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch (error) {
      console.warn("[copy] the clipboard refused", error);
      toast.error("Couldn't copy", { description: "Select the text and copy it yourself." });
    }
  };

  return (
    <IconButton
      label={copied ? "Copied" : label}
      size="icon-sm"
      className={className}
      onClick={() => void copy()}
    >
      {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
    </IconButton>
  );
}
