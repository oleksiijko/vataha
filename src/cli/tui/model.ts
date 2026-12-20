import { stripVTControlCharacters } from "node:util";
import { findActiveAtQuery, formatAtToken } from "@shared/at-refs";
import type { ComposerCommand } from "@shared/composer-tools";
import type { Item, State, Task } from "@shared/contracts";

/** Terminal escape sequences from tools and filenames must never become terminal commands. */
export function terminalText(text: string): string {
  return (
    stripVTControlCharacters(text)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal controls are untrusted data
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
      .replace(/\t/g, "  ")
  );
}

export function taskRows(
  state: State,
  projectId: string | null,
  expanded: ReadonlySet<string>,
): Task[] {
  const tasks = state.tasks.filter(
    (task) => task.archivedAt === null && (!projectId || task.projectId === projectId),
  );
  const rows: Task[] = [];
  for (const task of tasks
    .filter((task) => !task.parentTaskId)
    .sort((a, b) => a.position - b.position)) {
    rows.push(task);
    if (expanded.has(task.id))
      rows.push(
        ...tasks
          .filter((child) => child.parentTaskId === task.id)
          .sort((a, b) => a.createdAt - b.createdAt),
      );
  }
  return rows;
}

export function completions(
  text: string,
  caret: number,
  paths: string[],
  commands: ComposerCommand[],
) {
  const at = findActiveAtQuery(text, caret);
  if (at)
    return paths
      .filter((path) => path.toLowerCase().includes(at.query.toLowerCase()))
      .slice(0, 8)
      .map((path) => ({
        label: path,
        start: at.start,
        end: at.end,
        insert: `${formatAtToken(path)} `,
      }));
  const slash = /^\/([^\s]*)$/.exec(text.slice(0, caret));
  if (!slash) return [];
  return commands
    .filter((command) => command.name.startsWith(slash[1] ?? ""))
    .slice(0, 8)
    .map((command) => ({
      label: `/${command.name} — ${command.description}`,
      start: 0,
      end: caret,
      insert: `/${command.name} `,
    }));
}

export function itemText(item: Item): string {
  switch (item.kind) {
    case "user_message":
      return `You${item.queued ? " (queued)" : ""}: ${item.text}`;
    case "agent_message":
      return `Agent: ${item.text}`;
    case "agent_thought":
      return `Thought: ${item.text}`;
    case "notice":
      return `${item.level}: ${item.text}`;
    case "tool_call":
      return `${item.status}: ${item.title}\n${JSON.stringify(item.input ?? "")}\n${item.content.map((part) => JSON.stringify(part)).join("\n")}`;
    case "plan":
      return item.entries.map((entry) => `${entry.status}: ${entry.content}`).join("\n");
    case "question":
      return `Question (${item.status}): ${item.text}\n${item.options.join(" · ")}`;
    case "permission":
      return `Permission (${item.status}): ${item.toolCallId}\n${item.planReview?.text ?? ""}\n${item.options.map((option) => option.name).join(" · ")}`;
    case "room_digest":
      return "Room messages received";
    case "proposal":
      return "Setup proposal — review in the browser";
  }
}
