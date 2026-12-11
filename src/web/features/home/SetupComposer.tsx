import { MESSAGE_MAX } from "@shared/limits";
import { ArrowUpIcon } from "lucide-react";
import type { RefObject } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { useAutoGrow } from "@/ui/textarea";

interface SetupComposerProps {
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onChange: (text: string) => void;
  onSend: () => void;
  hasEngine: boolean;
  busy: boolean;
  working: boolean;
  hasPlan: boolean;
}

export function SetupComposer({
  input,
  text,
  onChange,
  onSend,
  hasEngine,
  busy,
  working,
  hasPlan,
}: SetupComposerProps) {
  useAutoGrow(input, text);
  const blocked = !hasEngine
    ? "Set up an engine first"
    : busy
      ? "Sending…"
      : !text.trim()
        ? "Write a message first"
        : undefined;
  return (
    <form
      aria-label="Setup message"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
      className="rounded-xl border border-border bg-surface transition-colors focus-within:border-ring"
    >
      <label htmlFor="setup-message" className="sr-only">
        Message the setup assistant
      </label>
      <textarea
        id="setup-message"
        ref={input}
        value={text}
        rows={1}
        maxLength={MESSAGE_MAX}
        disabled={!hasEngine}
        placeholder={
          hasEngine
            ? working
              ? "Queue a message"
              : "Describe what you want to do…"
            : "Set up an engine to start the chat"
        }
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onSend();
        }}
        className="field-sizing-content max-h-[calc(8lh+1rem)] min-h-[calc(2lh+1rem)] w-full resize-none bg-transparent px-3 py-2 text-body outline-none placeholder:text-muted-foreground disabled:opacity-50"
      />
      <div className="flex items-center justify-end px-2 pb-2">
        {!hasEngine ? (
          <Button asChild>
            <Link to="/settings?section=engines">Set up an engine</Link>
          </Button>
        ) : (
          <IconButton
            label={working ? "Queue message" : "Send message"}
            shortcut="Enter"
            variant={blocked || hasPlan ? "ghost" : "default"}
            className={cn(
              "rounded-full",
              !blocked && !hasPlan && "text-primary-foreground hover:text-primary-foreground",
            )}
            disabledReason={blocked}
            onClick={onSend}
          >
            <ArrowUpIcon />
          </IconButton>
        )}
      </div>
    </form>
  );
}
