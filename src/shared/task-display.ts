import type { Attention, TaskStatus } from "./contracts";
import { graphemes, stripHiddenChars } from "./hidden-chars";

const NEEDS_YOU_LABEL: Record<Attention["kind"], string> = {
  permission: "Needs an answer",
  question: "Needs an answer",
  gate: "Waiting for approval",
  failed: "Failed",
  interrupted: "Interrupted",
  room_paused: "Room paused",
  budget: "Budget reached",
  landing: "Integration needs you",
};

const STATUS_LABEL: Record<Exclude<TaskStatus, "needs_you">, string> = {
  todo: "To do",
  working: "Working",
  review: "Review",
  done: "Done",
};

/** The words for a status. `needs_you` is never a bare word: it says what is needed. */
export function statusLabel(status: TaskStatus, attention?: Attention | null): string {
  if (status === "needs_you") return NEEDS_YOU_LABEL[attention?.kind ?? "question"];
  return STATUS_LABEL[status];
}

const TITLE_TARGET = 60;

/** The prompt's first meaningful line, without Markdown markers, cut at a word near 60 characters. */
export function deriveTitle(prompt: string): string {
  const line =
    prompt
      .split("\n")
      .map((l) =>
        l
          .replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find((l) => l !== "") ?? "";
  const chars = [...line];
  let title = line;
  if (chars.length > TITLE_TARGET) {
    // The target counts code points. Segmenter needs a UTF-16 offset and can
    // move it back to the start of an emoji or combining sequence.
    const offset = chars.slice(0, TITLE_TARGET).join("").length;
    const end = graphemes.segment(line).containing(offset)?.index ?? offset;
    const cut = line.slice(0, end);
    const space = cut.lastIndexOf(" ");
    title = line[end] !== " " && space >= TITLE_TARGET / 2 ? cut.slice(0, space) : cut;
  }
  // A joiner valid between two letters can become invalid at the new end.
  const visible = stripHiddenChars(title.trimEnd(), "line").trim();
  if (!visible) return "Untitled task";
  return chars.length > TITLE_TARGET ? `${visible}…` : visible;
}
