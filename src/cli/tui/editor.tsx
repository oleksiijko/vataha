import { referenceFilesSchema } from "@shared/composer";
import { type ComposerCommand, commandsSchema } from "@shared/composer-tools";
import { type ItemOfKind, okSchema, type Task, taskSchema } from "@shared/contracts";
import { Text, useInput, usePaste } from "ink";
import { useEffect, useState } from "react";
import wrapAnsi from "wrap-ansi";
import type { ApiClient } from "../client";
import { completions, terminalText } from "./model";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type RequestItem = ItemOfKind<"permission"> | ItemOfKind<"question">;
export interface EditorProps {
  api: ApiClient;
  task: Task;
  request?: RequestItem;
  draft: string;
  saveDraft: (text: string) => void;
  close: () => void;
  submitted: (task?: Task) => void;
  failed: (error: unknown) => void;
  width: number;
}

export function Editor({
  api,
  task,
  request,
  draft,
  saveDraft,
  close,
  submitted,
  failed,
  width,
}: EditorProps) {
  const [text, setText] = useState(draft);
  const [caret, setCaret] = useState(text.length);
  const [choice, setChoice] = useState(0);
  const [paths, setPaths] = useState<string[]>([]);
  const [commands, setCommands] = useState<ComposerCommand[]>([]);
  const [busy, setBusy] = useState(false);
  const [discovery, setDiscovery] = useState(request ? "" : "Loading files and commands…");
  const suggestions = request ? [] : completions(text, caret, paths, commands);
  const segments = graphemes.segment(text);
  const previousCaret = segments.containing(Math.max(0, caret - 1))?.index ?? 0;
  const cursorText = segments.containing(caret)?.segment ?? " ";
  const nextCaret = Math.min(text.length, caret + cursorText.length);

  useEffect(() => {
    if (request) return;
    let active = true;
    void Promise.all([
      api("GET", `/api/tasks/${encodeURIComponent(task.id)}/reference-files`, referenceFilesSchema),
      api("GET", `/api/tasks/${encodeURIComponent(task.id)}/commands`, commandsSchema),
    ]).then(
      ([files, available]) => {
        if (!active) return;
        setPaths(files.paths);
        setCommands(available);
        setDiscovery(files.truncated ? "File list truncated; type a full @path if missing." : "");
      },
      (error: unknown) => {
        if (active) {
          setDiscovery("Completion unavailable. Esc and m to retry.");
          failed(error);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [api, task.id, request, failed]);

  function change(next: string, cursor: number) {
    setText(next);
    setCaret(cursor);
    setChoice(0);
    saveDraft(next);
  }
  function insert(input: string) {
    const clean = terminalText(input);
    change(text.slice(0, caret) + clean + text.slice(caret), caret + clean.length);
  }
  async function submit() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      if (request) {
        let body: unknown = { answer: text };
        if (request.kind === "permission") {
          const index = Number(text.trim());
          const option = request.options[index - 1];
          if (!Number.isInteger(index) || (index !== 0 && !option))
            throw new Error("Enter a shown option number, or 0 to reject.");
          body = {
            optionId: option?.id ?? null,
            ...(request.planReview
              ? {
                  expectedRevision: request.planReview.revision,
                  expectedPlanText: request.planReview.text,
                }
              : {}),
          };
        } else if (/^\d+$/.test(text.trim()) && request.options[Number(text) - 1]) {
          body = { answer: request.options[Number(text) - 1] };
        }
        await api(
          "POST",
          `/api/${request.kind === "permission" ? "permissions" : "questions"}/${encodeURIComponent(request.requestId)}/answer`,
          okSchema,
          body,
        );
        saveDraft("");
        submitted();
      } else {
        const updated = await api(
          "POST",
          `/api/tasks/${encodeURIComponent(task.id)}/send`,
          taskSchema,
          { text, expectedRevision: task.revision },
          task.revision,
        );
        saveDraft("");
        submitted(updated);
      }
    } catch (error) {
      setDiscovery("Draft kept. Esc, inspect the updated task, then reopen to retry.");
      failed(error);
    } finally {
      setBusy(false);
    }
  }
  usePaste((input) => {
    if (!busy) insert(input);
  });
  useInput((input, key) => {
    if (busy) return;
    if (key.escape) {
      close();
      return;
    }
    if (key.ctrl || key.meta || key.pageUp || key.pageDown) return;
    if (key.return) {
      void submit();
      return;
    }
    if (key.tab && suggestions.length) {
      const suggestion = suggestions[choice % suggestions.length];
      if (suggestion)
        change(
          text.slice(0, suggestion.start) + suggestion.insert + text.slice(suggestion.end),
          suggestion.start + suggestion.insert.length,
        );
      return;
    }
    if (key.upArrow || key.downArrow) {
      setChoice(
        (current) =>
          (current + (key.upArrow ? -1 : 1) + Math.max(1, suggestions.length)) %
          Math.max(1, suggestions.length),
      );
      return;
    }
    if (key.leftArrow) {
      setCaret(previousCaret);
      return;
    }
    if (key.rightArrow) {
      setCaret(nextCaret);
      return;
    }
    if (key.home) {
      setCaret(0);
      return;
    }
    if (key.end) {
      setCaret(text.length);
      return;
    }
    if (key.backspace && caret > 0) {
      change(text.slice(0, previousCaret) + text.slice(caret), previousCaret);
      return;
    }
    if (key.delete) {
      change(text.slice(0, caret) + text.slice(nextCaret), caret);
      return;
    }
    if (input) insert(input);
  });
  const beforeCursor = wrapAnsi(
    terminalText(text.slice(0, caret)).replaceAll("\n", "↵"),
    Math.max(1, width - 4),
    { hard: true, trim: false },
  )
    .split("\n")
    .at(-1);
  return (
    <>
      <Text bold wrap="truncate">
        {request ? "Answer" : "Message"}
        {busy ? " · Sending…" : " · Enter send · Esc back"}
      </Text>
      <Text wrap="truncate">
        {"> "}
        {beforeCursor}
        <Text inverse>{terminalText(cursorText).replaceAll("\n", "↵")}</Text>
        {terminalText(text.slice(nextCaret)).replaceAll("\n", "↵")}
      </Text>
      <Text dimColor wrap="truncate">
        {suggestions.length
          ? `Tab: ${terminalText(suggestions[choice % suggestions.length]?.label ?? "")} · ↑↓ choose`
          : discovery ||
            (request?.kind === "permission"
              ? "Option number · 0 reject"
              : request
                ? "Option number or answer text"
                : "@ files · / commands · paste supports multiple lines")}
      </Text>
    </>
  );
}
