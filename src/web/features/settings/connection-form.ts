import type { ConnectionPatch, NewConnection, PublicConnection } from "@shared/contracts";
import { COMMAND_MAX, NAME_MAX } from "@shared/limits";

export type Transport = PublicConnection["transport"];

/**
 * One environment variable or header. A stored one shows only its name: its value never
 * comes back from the core, so it can be kept, replaced with a new value or removed.
 */
export type SecretRow = {
  /** Stable React key; not sent anywhere. */
  rowId: string;
  name: string;
  value: string;
  stored: boolean;
  action: "keep" | "replace" | "remove";
};

export type ConnectionForm = {
  name: string;
  transport: Transport;
  command: string;
  /** One argument per line. */
  args: string;
  /** Empty while editing means "keep the saved address". */
  url: string;
  /** Environment variables (command) or headers (web address). */
  secrets: SecretRow[];
};

export type ConnectionField = "name" | "command" | "args" | "url" | "secrets";
export type SecretErrors = Record<string, { name?: string; value?: string }>;
export type ConnectionErrors = Partial<Record<ConnectionField, string>> & { rows?: SecretErrors };

let nextRow = 0;
export const newSecretRow = (name = ""): SecretRow => ({
  rowId: `row-${nextRow++}`,
  name,
  value: "",
  stored: false,
  action: "replace",
});

export function emptyConnectionForm(transport: Transport = "stdio"): ConnectionForm {
  return { name: "", transport, command: "", args: "", url: "", secrets: [] };
}

export function formFromConnection(connection: PublicConnection): ConnectionForm {
  const stored = (name: string): SecretRow => ({
    ...newSecretRow(name),
    stored: true,
    action: "keep",
  });
  return connection.transport === "stdio"
    ? {
        name: connection.name,
        transport: "stdio",
        command: connection.config.command,
        args: connection.config.args.join("\n"),
        url: "",
        secrets: connection.config.envKeys.map(stored),
      }
    : {
        name: connection.name,
        transport: "http",
        command: "",
        args: "",
        url: "",
        secrets: connection.config.headerNames.map(stored),
      };
}

const argList = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

const isWebAddress = (text: string) => {
  if (!URL.canParse(text)) return false;
  const { protocol } = new URL(text);
  return protocol === "http:" || protocol === "https:";
};

/** Header names compare without case; environment variable names with it. */
const secretKey = (transport: Transport, name: string) =>
  transport === "http" ? name.trim().toLowerCase() : name.trim();

/**
 * The same rules the core applies (newConnectionSchema / connectionPatchSchema), checked
 * before sending so each message lands next to its field. `editing` relaxes what an edit
 * may leave alone: an empty address keeps the saved one.
 */
export function validateConnectionForm(form: ConnectionForm, editing: boolean): ConnectionErrors {
  const errors: ConnectionErrors = {};
  const name = form.name.trim();
  if (name === "") errors.name = "Give the connection a name.";
  else if (name.length > NAME_MAX) errors.name = `Use at most ${NAME_MAX} characters.`;

  if (form.transport === "stdio") {
    const command = form.command.trim();
    if (command === "") errors.command = "Enter the program to start, for example npx.";
    else if (/[\r\n]/.test(command)) errors.command = "Use one line.";
    else if (command.length > COMMAND_MAX) errors.command = "This command is too long.";
    const args = argList(form.args);
    if (args.length > 50) errors.args = "Use at most 50 arguments.";
    else if (args.some((arg) => arg.length > COMMAND_MAX)) errors.args = "An argument is too long.";
  } else {
    const url = form.url.trim();
    if (url === "" && !editing) errors.url = "Enter the server's address.";
    else if (url !== "" && !isWebAddress(url)) {
      errors.url = "Use an address that starts with https:// or http://.";
    }
  }

  const rows: SecretErrors = {};
  const seen = new Set<string>();
  for (const row of form.secrets) {
    if (row.action === "remove") continue;
    const rowErrors: { name?: string; value?: string } = {};
    const key = secretKey(form.transport, row.name);
    if (key === "") rowErrors.name = "Enter a name.";
    else if (row.name.trim().length > 200) rowErrors.name = "Use at most 200 characters.";
    else if (seen.has(key)) rowErrors.name = "This name is already in the list.";
    seen.add(key);
    if (row.action === "replace" && row.value === "") rowErrors.value = "Enter a value.";
    else if (row.value.length > COMMAND_MAX) rowErrors.value = "This value is too long.";
    if (rowErrors.name || rowErrors.value) rows[row.rowId] = rowErrors;
  }
  if (Object.keys(rows).length > 0) errors.rows = rows;
  return errors;
}

export const hasErrors = (errors: ConnectionErrors) =>
  Object.entries(errors).some(([, value]) => value !== undefined);

/** Values to send: new and replaced rows only. */
function secretValues(form: ConnectionForm): Record<string, string> {
  const values: Record<string, string> = {};
  for (const row of form.secrets) {
    if (row.action === "replace") values[row.name.trim()] = row.value;
  }
  return values;
}

export function toNewConnection(form: ConnectionForm): NewConnection {
  const name = form.name.trim();
  return form.transport === "stdio"
    ? {
        name,
        transport: "stdio",
        enabled: true,
        config: {
          command: form.command.trim(),
          args: argList(form.args),
          env: secretValues(form),
        },
      }
    : {
        name,
        transport: "http",
        enabled: true,
        config: { url: form.url.trim(), headers: secretValues(form) },
      };
}

/**
 * Only what changed, in the core's merge format: a string sets a secret, null removes it,
 * anything not named is kept. Null when nothing changed.
 */
export function toConnectionPatch(
  form: ConnectionForm,
  original: PublicConnection,
): ConnectionPatch | null {
  const patch: ConnectionPatch = {};
  const name = form.name.trim();
  if (name !== original.name) patch.name = name;

  // Removals first: a new row may reuse the name of one being removed.
  const secrets: Record<string, string | null> = {};
  for (const row of form.secrets) {
    if (row.stored && row.action === "remove") secrets[row.name] = null;
  }
  Object.assign(secrets, secretValues(form));
  const secretsChanged = Object.keys(secrets).length > 0;

  const config: NonNullable<ConnectionPatch["config"]> = {};
  if (original.transport === "stdio") {
    const command = form.command.trim();
    if (command !== original.config.command) config.command = command;
    const args = argList(form.args);
    if (args.join("\n") !== original.config.args.join("\n")) config.args = args;
    if (secretsChanged) config.env = secrets;
  } else {
    const url = form.url.trim();
    if (url !== "") config.url = url;
    if (secretsChanged) config.headers = secrets;
  }
  if (Object.keys(config).length > 0) patch.config = config;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** Which form field a path in the core's 400 message is about. */
export function connectionFieldOf(path: string): ConnectionField | null {
  if (path === "name") return "name";
  if (path === "config.command") return "command";
  if (path.startsWith("config.args")) return "args";
  if (path === "config.url") return "url";
  if (path.startsWith("config.env") || path.startsWith("config.headers")) return "secrets";
  return null;
}
