import { MESSAGE_MAX } from "@shared/limits";
import { ArrowUpIcon, MessagesSquareIcon } from "lucide-react";
import type { RefObject } from "react";
import { Link } from "react-router";
import { Button } from "@/ui/button";
import { useAutoGrow } from "@/ui/textarea";

interface SetupComposerProps {
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onChange: (text: string) => void;
  onSend: () => void;
  hasEngine: boolean;
  tasksOnly: boolean;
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
  tasksOnly,
  busy,
  working,
  hasPlan,
}: SetupComposerProps) {
  useAutoGrow(input, text);
  const unavailable = tasksOnly
    ? "Setup chat requires Claude Code with ACP"
    : "Set up an engine to start the chat";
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
      className="rounded-xl border border-border bg-surface transition-colors has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-1 has-[textarea:focus-visible]:ring-ring"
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
          hasEngine ? (working ? "Queue a message" : "Describe what you want to do…") : unavailable
        }
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onSend();
        }}
        className="field-sizing-content max-h-[calc(8lh+1rem)] min-h-[calc(2lh+1rem)] w-full resize-none bg-transparent px-3 py-2 text-body outline-none placeholder:text-muted-foreground disabled:opacity-50"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-border bg-surface-2 p-2">
        <span className="flex items-center gap-1.5 pl-1 text-meta text-muted-foreground">
          <MessagesSquareIcon aria-hidden className="size-4" /> Setup assistant
        </span>
        {!hasEngine ? (
          <Button asChild variant={tasksOnly ? "outline" : "default"}>
            <Link to="/settings?section=engines">Set up an engine</Link>
          </Button>
        ) : (
          <Button
            type="submit"
            aria-label={working ? "Queue message" : "Send message"}
            aria-keyshortcuts="Enter"
            variant={hasPlan ? "outline" : "default"}
            disabledReason={blocked}
          >
            {working ? "Queue" : "Send"} <ArrowUpIcon aria-hidden />
          </Button>
        )}
      </div>
    </form>
  );
}
