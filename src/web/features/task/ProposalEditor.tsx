import type { SetupOperation } from "@shared/contracts";
import { useId } from "react";
import { CommandField, Field } from "@/ui/field";
import { Input } from "@/ui/input";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";

/** Edits stay in the card until its single confirmation applies the plan. */
export function ProposalEditor({
  operation: op,
  onChange,
  breakDown = false,
}: {
  operation: SetupOperation;
  breakDown?: boolean;
  onChange: (operation: SetupOperation) => void;
}) {
  const id = useId();
  const text = (
    label: string,
    value: string,
    change: (value: string) => void,
    multiline = false,
  ) => {
    const fieldId = `${id}-${label}`;
    return (
      <Field id={fieldId} label={label}>
        {multiline ? (
          <Textarea id={fieldId} value={value} onChange={(event) => change(event.target.value)} />
        ) : (
          <Input id={fieldId} value={value} onChange={(event) => change(event.target.value)} />
        )}
      </Field>
    );
  };
  switch (op.op) {
    case "create_task":
      return (
        <>
          {text("Title", op.title ?? "", (title) => onChange({ ...op, title: title || undefined }))}
          {text("Prompt", op.prompt, (prompt) => onChange({ ...op, prompt }), true)}
          {text("Base branch", op.baseRef ?? "", (baseRef) =>
            onChange({ ...op, baseRef: baseRef || undefined }),
          )}
          {!breakDown && (
            <label htmlFor={`${id}-toggle`} className="flex items-center gap-2">
              <Switch
                id={`${id}-toggle`}
                checked={op.start}
                onCheckedChange={(start) => onChange({ ...op, start })}
              />
              Start after confirmation
            </label>
          )}
        </>
      );
    case "create_agent":
      return (
        <>
          {text("Name", op.name, (name) => onChange({ ...op, name }))}
          {text("Model", op.model ?? "", (model) => onChange({ ...op, model: model || undefined }))}
          {text("Mode", op.engineMode ?? "", (engineMode) =>
            onChange({ ...op, engineMode: engineMode || undefined }),
          )}
          {text(
            "Instructions",
            op.instructions ?? "",
            (instructions) => onChange({ ...op, instructions }),
            true,
          )}
          <label htmlFor={`${id}-toggle`} className="flex items-center gap-2">
            <Switch
              id={`${id}-toggle`}
              checked={op.autonomy === "free"}
              onCheckedChange={(free) => onChange({ ...op, autonomy: free ? "free" : "ask" })}
            />
            Works freely
          </label>
        </>
      );
    case "add_project":
      return (
        <>
          {text("Name", op.name ?? "", (name) => onChange({ ...op, name: name || undefined }))}
          {text("Folder", op.path, (path) => onChange({ ...op, path }))}
          <CommandField
            id={`${id}-setup`}
            label="Setup command"
            value={op.setupCommand ?? ""}
            onChange={(setupCommand) =>
              onChange({ ...op, setupCommand: setupCommand || undefined })
            }
          />
          <CommandField
            id={`${id}-check`}
            label="Check command"
            value={op.checkCommand ?? ""}
            onChange={(checkCommand) =>
              onChange({ ...op, checkCommand: checkCommand || undefined })
            }
          />
        </>
      );
    case "set_project_commands":
      return (
        <>
          <CommandField
            id={`${id}-setup`}
            label="Setup command"
            value={op.setupCommand ?? ""}
            onChange={(setupCommand) => onChange({ ...op, setupCommand: setupCommand || null })}
          />
          <CommandField
            id={`${id}-check`}
            label="Check command"
            value={op.checkCommand ?? ""}
            onChange={(checkCommand) => onChange({ ...op, checkCommand: checkCommand || null })}
          />
        </>
      );
    case "create_flow":
    case "create_room":
      return text("Name", op.name, (name) => onChange({ ...op, name }));
    case "add_connection": {
      const connection = op.connection;
      return (
        <>
          {text("Name", op.name, (name) => onChange({ ...op, name }))}
          {connection.transport === "http" ? (
            text("URL", connection.url, (url) =>
              onChange({ ...op, connection: { ...connection, url } }),
            )
          ) : (
            <>
              <CommandField
                id={`${id}-command`}
                label="Command"
                value={connection.command}
                onChange={(command) => onChange({ ...op, connection: { ...connection, command } })}
              />
              {connection.args.map((argument, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: argv positions are fixed and can contain equal values
                <div key={`${id}-argument-${index}`}>
                  {text(`Argument ${index + 1}`, argument, (value) =>
                    onChange({
                      ...op,
                      connection: { ...connection, args: connection.args.with(index, value) },
                    }),
                  )}
                </div>
              ))}
            </>
          )}
        </>
      );
    }
  }
}
