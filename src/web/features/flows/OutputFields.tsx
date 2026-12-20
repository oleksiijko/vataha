import { type OutputSchema, outputFieldSchema } from "@shared/contracts";
import { FLOW_OUTPUT_MAX_FIELDS } from "@shared/limits";
import { Trash2 } from "lucide-react";
import { Button } from "@/ui/button";
import { Field } from "@/ui/field";
import { IconButton } from "@/ui/icon-button";
import { fieldClass, Input } from "@/ui/input";

export function OutputFields({
  value,
  onChange,
}: {
  value: OutputSchema;
  onChange: (fields: OutputSchema) => void;
}) {
  return (
    <section className="grid gap-3" aria-label="Output schema">
      <h3 className="font-medium text-ui">Output fields</h3>
      {value.map((field, index) => (
        <div
          className="grid gap-2 border-b border-border pb-3"
          // biome-ignore lint/suspicious/noArrayIndexKey: schema fields are positional editable entries
          key={index}
        >
          <Field id={`output-name-${index}`} label={`Field ${index + 1}`}>
            <Input
              id={`output-name-${index}`}
              value={field.name}
              required
              pattern="[A-Za-z_][A-Za-z0-9_]{0,63}"
              maxLength={64}
              onChange={(event) =>
                onChange(
                  value.map((entry, i) =>
                    i === index ? { ...entry, name: event.target.value } : entry,
                  ),
                )
              }
            />
          </Field>
          <div className="flex items-end gap-2">
            <Field id={`output-type-${index}`} label="Type">
              <select
                id={`output-type-${index}`}
                className={`${fieldClass} h-8 px-2`}
                value={field.type}
                onChange={(event) => {
                  const type = outputFieldSchema.shape.type.safeParse(event.target.value);
                  if (type.success)
                    onChange(
                      value.map((entry, i) =>
                        i === index ? { ...entry, type: type.data } : entry,
                      ),
                    );
                }}
              >
                {outputFieldSchema.shape.type.options.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </Field>
            <IconButton
              label={`Remove output field ${index + 1}`}
              onClick={() => onChange(value.filter((_, i) => i !== index))}
            >
              <Trash2 />
            </IconButton>
          </div>
        </div>
      ))}
      <Button
        variant="outline"
        disabled={value.length >= FLOW_OUTPUT_MAX_FIELDS}
        onClick={() => onChange([...value, { name: "", type: "string" }])}
      >
        Add output field
      </Button>
    </section>
  );
}
