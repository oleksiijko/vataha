import { type FlatValue, type Predicate, predicateOpSchema } from "@shared/contracts";
import { PREDICATE_MAX_ITEMS } from "@shared/limits";
import { useId, useState } from "react";
import { Button } from "@/ui/button";
import { Field } from "@/ui/field";
import { fieldClass, Input } from "@/ui/input";
import { COMPARISONS, predicateValue, type ValueKind, valueKind } from "./predicate";

export function PredicateBuilder({
  value,
  onChange,
}: {
  value: Predicate;
  onChange: (value: Predicate) => void;
}) {
  const id = useId();
  if (!("field" in value)) {
    const all = "all" in value;
    const children = all ? value.all : value.any;
    return (
      <div className="grid gap-3 rounded-lg border border-border p-3">
        <Field id={id} label="Match">
          <select
            id={id}
            className={`${fieldClass} h-8 px-2`}
            value={all ? "all" : "any"}
            onChange={(event) =>
              onChange(event.target.value === "all" ? { all: children } : { any: children })
            }
          >
            <option value="all">All conditions</option>
            <option value="any">Any condition</option>
          </select>
        </Field>
        {children.map((child, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the contract has positional entries without ids
          <div key={`${id}-${index}`} className="grid gap-2">
            <PredicateBuilder
              value={child}
              onChange={(next) =>
                onChange(
                  all
                    ? { all: children.map((entry, i) => (i === index ? next : entry)) }
                    : { any: children.map((entry, i) => (i === index ? next : entry)) },
                )
              }
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const kept = children.filter((_, i) => i !== index);
                if (kept.length === 1 && kept[0]) onChange(kept[0]);
                else if (kept.length) onChange(all ? { all: kept } : { any: kept });
              }}
              disabled={children.length === 1}
            >
              Remove condition
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={children.length >= PREDICATE_MAX_ITEMS}
          onClick={() => {
            const next = [...children, { field: "outcome", op: "==" as const, value: "ok" }];
            onChange(all ? { all: next } : { any: next });
          }}
        >
          Add condition
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      <Field id={`${id}-what`} label="What">
        <select
          id={`${id}-what`}
          className={`${fieldClass} h-8 px-2`}
          value={value.field.startsWith("data.") ? "data" : value.field}
          onChange={(event) =>
            onChange({
              field: event.target.value === "data" ? "data.approved" : event.target.value,
              op: "==",
              value:
                event.target.value === "exitCode" ? 0 : event.target.value === "data" ? true : "ok",
            })
          }
        >
          <option value="outcome">Previous outcome</option>
          <option value="exitCode">Previous command exit code</option>
          <option value="data">Reported value</option>
        </select>
      </Field>
      {value.field.startsWith("data.") && (
        <Field id={`${id}-key`} label="Value name">
          <Input
            id={`${id}-key`}
            maxLength={64}
            value={value.field.slice(5)}
            onChange={(event) => onChange({ ...value, field: `data.${event.target.value}` })}
          />
        </Field>
      )}
      <Field id={`${id}-comparison`} label="Comparison">
        <select
          id={`${id}-comparison`}
          className={`${fieldClass} h-8 px-2`}
          value={value.op}
          onChange={(event) => {
            const parsed = predicateOpSchema.safeParse(event.target.value);
            if (parsed.success) onChange({ ...value, op: parsed.data });
          }}
        >
          {Object.entries(COMPARISONS).map(([op, label]) => (
            <option key={op} value={op}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <PredicateValue key={`${id}-${value.field}`} predicate={value} onChange={onChange} />
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange({ all: [value, { field: "outcome", op: "==", value: "ok" }] })}
      >
        Combine conditions
      </Button>
    </div>
  );
}
function PredicateValue({
  predicate,
  onChange,
}: {
  predicate: Extract<Predicate, { field: string }>;
  onChange: (value: Predicate) => void;
}) {
  const id = useId();
  const presets: FlatValue[] =
    predicate.field === "exitCode" ? [0, 1] : ["ok", "passed", "failed", "approved", true, false];
  const [customChosen, setCustom] = useState(false);
  const custom = customChosen || !presets.includes(predicate.value);
  const kind = valueKind(predicate.value);
  const [numberDraft, setNumberDraft] = useState<{ value: FlatValue; text: string } | null>(null);
  const rawNumber = numberDraft?.value === predicate.value ? numberDraft.text : null;
  const invalid = rawNumber !== null && predicateValue("number", rawNumber) === undefined;
  return (
    <>
      <Field id={id} label="Value">
        <select
          id={id}
          className={`${fieldClass} h-8 px-2`}
          value={custom ? "custom" : JSON.stringify(predicate.value)}
          onChange={(event) => {
            if (event.target.value === "custom") {
              setCustom(true);
              return;
            }
            const selected = presets.find((value) => JSON.stringify(value) === event.target.value);
            if (selected !== undefined) {
              setCustom(false);
              onChange({ ...predicate, value: selected });
            }
          }}
        >
          {presets.map((value) => (
            <option key={JSON.stringify(value)} value={JSON.stringify(value)}>
              {predicate.field === "exitCode"
                ? value === 0
                  ? "Passed (0)"
                  : "Failed (1)"
                : String(value)}
            </option>
          ))}
          <option value="custom">Custom value…</option>
        </select>
      </Field>
      {custom && (
        <div className="grid gap-2 rounded-md border border-border p-2">
          <Field id={`${id}-type`} label="Value type">
            <select
              id={`${id}-type`}
              className={`${fieldClass} h-8 px-2`}
              value={kind}
              onChange={(event) => {
                const next = event.target.value as ValueKind;
                onChange({
                  ...predicate,
                  value:
                    predicateValue(
                      next,
                      next === "number" ? "0" : next === "boolean" ? "true" : "",
                    ) ?? null,
                });
                setNumberDraft(null);
              }}
            >
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="boolean">True or false</option>
              <option value="empty">Empty</option>
            </select>
          </Field>
          {kind !== "empty" && (
            <Field
              id={`${id}-value`}
              label="Compare with"
              error={invalid ? "Enter a number." : undefined}
            >
              {kind === "boolean" ? (
                <select
                  id={`${id}-value`}
                  className={`${fieldClass} h-8 px-2`}
                  value={String(predicate.value)}
                  onChange={(event) =>
                    onChange({ ...predicate, value: event.target.value === "true" })
                  }
                >
                  <option value="true">True</option>
                  <option value="false">False</option>
                </select>
              ) : (
                <Input
                  id={`${id}-value`}
                  type={kind === "number" ? "number" : "text"}
                  step="any"
                  required={kind === "number"}
                  value={rawNumber ?? String(predicate.value)}
                  onChange={(event) => {
                    const next = predicateValue(kind, event.target.value);
                    if (kind === "number")
                      setNumberDraft({ value: next ?? predicate.value, text: event.target.value });
                    if (next !== undefined) onChange({ ...predicate, value: next });
                  }}
                />
              )}
            </Field>
          )}
        </div>
      )}
    </>
  );
}
