import { skillEngine } from "@shared/agent-skills";
import { type Engine, skillNameInput } from "@shared/contracts";
import { AGENT_SKILLS_MAX } from "@shared/limits";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { Hint } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";

export function SkillsPicker({
  engine,
  projectId,
  value,
  onChange,
}: {
  engine: Engine | undefined;
  projectId?: string;
  value: string[];
  onChange: (skills: string[]) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string>();
  const supported = !!engine && skillEngine(engine) !== null;
  const discovery = useQuery({
    queryKey: ["engine-skills", engine?.id, projectId],
    queryFn: ({ signal }) => api.engines.skills(engine?.id ?? "", projectId, signal),
    enabled: supported,
    staleTime: 30_000,
  });
  const add = (raw: string) => {
    const parsed = skillNameInput.safeParse(raw);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter a skill name.");
      return;
    }
    if (value.includes(parsed.data)) {
      setError("This skill is already selected.");
      return;
    }
    if (value.length >= AGENT_SKILLS_MAX) {
      setError(`Choose at most ${AGENT_SKILLS_MAX} skills.`);
      return;
    }
    onChange([...value, parsed.data]);
    setQuery("");
    setError(undefined);
  };
  const suggestions = (discovery.data?.skills ?? [])
    .filter(
      (skill) =>
        !value.includes(skill.name) &&
        skill.name.toLocaleLowerCase().includes(query.replace(/^[\s/]+/, "").toLocaleLowerCase()),
    )
    .slice(0, 8);
  return (
    <Field
      id={id}
      label="Skills"
      error={error}
      hint={
        <>
          Skill discovery and support{" "}
          <Hint label="About skills">
            {supported
              ? `Selected skills are requested when a task first runs. Suggestions include user skills${projectId ? " and this project's skills" : ""}; an undiscovered name must exist in the engine's environment.`
              : "This engine ignores skill selections in Vataha. Saved selections are kept if you change engines."}
          </Hint>
        </>
      }
    >
      {value.length > 0 && (
        <ul aria-label="Selected skills" className="flex flex-wrap gap-1">
          {value.map((name) => (
            <li
              key={name}
              className="flex max-w-full items-center rounded-md bg-surface-2 pl-2 text-meta"
            >
              <Truncated>/{name}</Truncated>
              <IconButton
                label={`Remove skill ${name}`}
                size="icon-sm"
                onClick={() => onChange(value.filter((skill) => skill !== name))}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <>
          <div className="flex gap-2">
            <Input
              id={id}
              value={query}
              placeholder="Find or enter a skill"
              aria-invalid={!!error}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(event) => {
                setQuery(event.target.value);
                setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();
                  add(query);
                }
              }}
            />
            <Button variant="outline" disabled={!query.trim()} onClick={() => add(query)}>
              Add
            </Button>
          </div>
          {discovery.isPending ? (
            <p role="status" className="text-meta text-muted-foreground">
              Finding skills…
            </p>
          ) : discovery.isError ? (
            <div role="alert">
              <FailureMessage failure={describeFailure(discovery.error)} />
              <Button variant="link" onClick={() => void discovery.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              {suggestions.length > 0 ? (
                <ul
                  aria-label="Discovered skills"
                  className="max-h-36 overflow-y-auto rounded-md border border-border"
                >
                  {suggestions.map((skill) => (
                    <li key={skill.name}>
                      <button
                        type="button"
                        onClick={() => add(skill.name)}
                        className="flex w-full items-start justify-between gap-2 px-2 py-1.5 text-left text-ui hover:bg-accent"
                        title={skill.description}
                      >
                        <Truncated>/{skill.name}</Truncated>
                        <span className="shrink-0 text-meta text-muted-foreground">
                          {skill.source}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-muted-foreground">
                  {discovery.data?.skills.length
                    ? "No other matching skills. Enter a name to add it."
                    : "No skills found. Enter a name to add it."}
                </p>
              )}
              {discovery.data?.warnings.map((warning) => (
                <p key={warning} role="status" className="text-meta text-warning-foreground">
                  {warning}
                </p>
              ))}
            </>
          )}
        </>
      ) : (
        <p className="text-meta text-muted-foreground">
          {engine ? "This engine ignores skill selections." : "Choose an engine to select skills."}
        </p>
      )}
    </Field>
  );
}
