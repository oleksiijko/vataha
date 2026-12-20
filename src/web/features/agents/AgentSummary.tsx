import { skillEngine } from "@shared/agent-skills";
import type { Agent, Engine, LaunchSnapshot } from "@shared/contracts";
import { autonomyLabel, DRIVER_LABEL } from "@/features/settings/engine-status";
import { PropertyRow } from "@/ui/layout";

interface AgentSummaryProps {
  settings:
    | Pick<
        Agent,
        | "name"
        | "color"
        | "engineId"
        | "model"
        | "engineMode"
        | "autonomy"
        | "instructions"
        | "skills"
      >
    | LaunchSnapshot;
  engine?: Engine | null;
}

/** Shared by picker details and the task's retained launch. Imported text stays plain text. */
export function AgentSummary({ settings, engine }: AgentSummaryProps) {
  const frozen = "sessionId" in settings;
  const driver = frozen ? settings.driver : engine?.driver;
  const label = frozen ? settings.engineLabel : engine?.label;
  return (
    <div className="min-w-0 text-ui [overflow-wrap:anywhere]">
      <PropertyRow wrap label="Agent">
        {settings.name ?? "Previous agent"}
      </PropertyRow>
      <PropertyRow wrap label="Engine">
        {label ?? settings.engineId}
      </PropertyRow>
      {driver && (
        <PropertyRow wrap label="Driver">
          {DRIVER_LABEL[driver]}
        </PropertyRow>
      )}
      <PropertyRow wrap label="Model">
        {frozen ? (
          <>
            Requested {settings.model ?? "engine default"} — the engine is using{" "}
            {settings.effectiveModel ?? "unknown"}
          </>
        ) : (
          (settings.model ?? "Engine default")
        )}
      </PropertyRow>
      {(frozen || settings.engineMode !== null || (engine?.modes.length ?? 0) > 0) && (
        <PropertyRow wrap label={driver === "exec" ? "Effort" : "Mode"}>
          {frozen ? (
            <>
              Requested {settings.engineMode ?? "engine default"} — the engine is using{" "}
              {settings.effectiveMode ?? "unknown"}
            </>
          ) : (
            (settings.engineMode ?? "Engine default")
          )}
        </PropertyRow>
      )}
      <PropertyRow wrap label="Autonomy">
        {autonomyLabel(settings.autonomy, driver)}
      </PropertyRow>
      <details className="mt-3 rounded-lg border border-border p-3">
        <summary className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-ring">
          Agent instructions
        </summary>
        <p className="mt-2 whitespace-pre-wrap text-muted-foreground">
          {settings.instructions ?? "Not recorded for this earlier session."}
          {settings.instructions === "" && "No instructions."}
        </p>
      </details>
      <PropertyRow wrap label="Skills">
        {settings.skills?.map((skill) => `/${skill}`).join(", ") ||
          (settings.skills ? "None" : "Not recorded")}
        {(frozen ? settings.skillsSupported === false : engine && skillEngine(engine) === null) && (
          <span className="block text-meta text-muted-foreground">Ignored by this engine.</span>
        )}
      </PropertyRow>
    </div>
  );
}
