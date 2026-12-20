// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
// Decode only portable fields. Native validation, engine mapping and confirmation still apply.
import { z } from "zod";
import { bundleEngineSchema, EXPORT_FORMAT, EXPORT_VERSION, type ImportPlan } from "./config";
import {
  type Block,
  blockAccessSchema,
  type FlowEdge,
  flatValueSchema,
  flowGraphSchema,
  nameInput,
} from "./contracts";
import * as L from "./limits";

export const LEGACY_BUNDLE_FORMAT = "agetor-bundle";

export const legacyBundleSchema = z.object({
  format: z.literal(LEGACY_BUNDLE_FORMAT),
  version: z.union([z.literal(1), z.literal(2)]),
  agents: z
    .array(
      z.object({
        key: z.string(),
        name: nameInput,
        harness: bundleEngineSchema,
        model: z.string().default(""),
        instructions: z.string().default(""),
        skills: z.array(z.string()).default([]),
      }),
    )
    .max(L.IMPORT_AGENTS_MAX),
  pipelines: z.array(z.unknown()).max(L.IMPORT_FLOWS_MAX),
});

const pipelineSchema = z
  .object({
    name: nameInput,
    description: z.string().optional(),
    maxSteps: z.number().int().positive(),
    graph: z.strictObject({
      steps: z.array(z.unknown()).min(1).max(L.FLOW_MAX_BLOCKS),
      edges: flowGraphSchema.shape.edges.max(L.FLOW_MAX_EDGES),
      startStepId: z.string().nullable(),
      limits: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .strict();

const operations = { eq: "==", ne: "!=", lt: "<", gt: ">", contains: "contains" } as const;
const conditionSchema = z.strictObject({
  op: z.enum(["eq", "ne", "lt", "gt", "contains"]),
  left: z.strictObject({
    ref: z.strictObject({ source: z.literal("input"), path: z.tuple([z.string().min(1)]) }),
  }),
  right: z.strictObject({ value: flatValueSchema }),
});
const baseStepSchema = z.strictObject({
  id: z.string(),
  name: nameInput,
  position: z.object({ x: z.number(), y: z.number() }),
  instructions: z.string().default(""),
  transition: z.enum(["choose", "all"]).default("choose"),
  join: z.enum(["any", "all"]).default("any"),
  subagents: z.strictObject({ agents: z.array(z.string()).max(0), cap: z.null() }).optional(),
});
const stepSchema = baseStepSchema.extend({
  type: z.literal("agent").optional(),
  agent: z.string().nullable(),
  kind: z.string().min(1).max(L.NAME_MAX).default("agent"),
  access: blockAccessSchema.default("write"),
  approval: z.strictObject({ prompt: z.string() }).optional(),
  condition: conditionSchema.optional(),
  recordKinds: z
    .array(
      z.enum([
        "report",
        "hypothesis",
        "fact",
        "objection",
        "test-result",
        "decision",
        "open-question",
        "project-map",
      ]),
    )
    .max(8)
    .optional(),
  outputSchema: z
    .strictObject({
      properties: z.record(
        z.string(),
        z.strictObject({ type: z.enum(["string", "number", "boolean"]) }),
      ),
      required: z.array(z.string()).max(L.FLOW_OUTPUT_MAX_FIELDS),
    })
    .optional(),
});

// The two v2 writers distinguish human review by type or by an approval kind.
const portableStepSchema = z.discriminatedUnion("type", [
  stepSchema,
  baseStepSchema.extend({ type: z.literal("human"), agent: z.null() }),
]);

export function convertLegacyBundle(bundle: z.infer<typeof legacyBundleSchema>, plan: ImportPlan) {
  const engines = new Map<string, z.infer<typeof bundleEngineSchema>>();
  plan.warnings.push(
    "Profiles start with Ask first. Engine modes, effort, speed, extra arguments and environment variables are not imported.",
  );
  const agents = bundle.agents.map(({ key, name, harness, model, instructions, skills }) => {
    const known = engines.get(harness.id);
    if (known && (known.kind !== harness.kind || known.label !== harness.label)) {
      plan.problems.push(
        `Conflicting definitions for engine "${harness.id}". Check the source file.`,
      );
    }
    engines.set(harness.id, harness);
    return {
      key,
      name,
      engineId: harness.id,
      model: model.trim() || null,
      engineMode: null,
      autonomy: "ask",
      color: "blue",
      instructions,
      skills,
      args: [],
    };
  });
  const flows = bundle.pipelines.flatMap((raw, index) => {
    const parsed = pipelineSchema.safeParse(raw);
    if (!parsed.success) {
      plan.problems.push(
        `Flow ${index + 1} cannot be converted. ${parsed.error.issues[0]?.message}`,
      );
      return [];
    }
    const { name, graph, maxSteps, description } = parsed.data;
    const errors: string[] = [];
    const blocks: Block[] = [];
    const humanSteps = new Set<string>();
    let hasRecords = false;
    const edges = graph.edges;
    for (const key of Object.keys(graph.limits ?? {})) {
      if (!["maxParallel", "oneWriter"].includes(key)) errors.push(`Unsupported limit "${key}".`);
    }
    if (description)
      plan.warnings.push(`"${name}" has a description that will remain in the source file.`);
    for (const [i, rawStep] of graph.steps.entries()) {
      const checked = portableStepSchema.safeParse(rawStep);
      if (!checked.success) {
        const issue = checked.error.issues[0];
        errors.push(
          `Step ${i + 1} (${issue?.path.join(".") || "settings"}) cannot be converted. ${issue?.message}`,
        );
        continue;
      }
      if (checked.data.type === "human") {
        const { id, name, position, instructions } = checked.data;
        if (bundle.version !== 2) errors.push(`"${name}" requires a v2 bundle.`);
        humanSteps.add(id);
        blocks.push({ id, name, position, type: "gate", prompt: instructions });
        continue;
      }
      if (checked.data.recordKinds?.length) hasRecords = true;
      const converted = convertStep(checked.data, edges);
      if (typeof converted === "string") errors.push(converted);
      else blocks.push(converted);
    }
    const roots = blocks.filter((block) => !edges.some((edge) => edge.to === block.id));
    const startBlockId = graph.startStepId ?? (roots.length === 1 ? roots[0]?.id : undefined);
    if (!startBlockId) errors.push("Choose one start step in the source flow.");
    for (const id of humanSteps) {
      const incoming = edges.filter((edge) => edge.to === id);
      if (
        startBlockId === id ||
        incoming.length !== 1 ||
        incoming.some((edge) => humanSteps.has(edge.from))
      )
        errors.push(`Human review "${id}" must follow one Agent step.`);
    }
    if (errors.length) {
      plan.problems.push(`Flow ${index + 1} ("${name}") — ${errors.join(" ")}`);
      return [];
    }
    if (hasRecords)
      plan.warnings.push(
        `"${name}" stores records as text fields in each run. There is no cross-run lookup or automatic source verification.`,
      );
    return [{ name, graph: { blocks, edges, startBlockId, maxSteps } }];
  });
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    engines: [...engines.values()],
    agents,
    flows,
  };
}

/** A conversion refusal blocks the entire import until the user chooses a different selection. */
function convertStep(step: z.infer<typeof stepSchema>, edges: FlowEdge[]): Block | string {
  const {
    id,
    name,
    position,
    agent,
    kind,
    instructions,
    access,
    approval,
    condition,
    recordKinds,
    outputSchema,
  } = step;
  const base = { id, name, position };
  if (step.type === "agent" && kind !== "agent") return `"${name}" has conflicting step types.`;
  const out = edges.filter((edge) => edge.from === id);
  if (
    (step.transition === "all" && out.length > 1) ||
    (step.join === "all" && edges.filter((edge) => edge.to === id).length > 1)
  )
    return `"${name}" requires parallel branches or a join.`;

  if (kind === "agent" && agent && !condition && !approval) {
    const fields =
      outputSchema &&
      Object.entries(outputSchema.properties).map(([field, definition]) => ({
        name: field,
        type: definition.type,
      }));
    if (
      outputSchema &&
      fields &&
      (fields.length !== outputSchema.required.length ||
        fields.some((field) => !outputSchema.required.includes(field.name)))
    )
      return `"${name}" has optional or missing output fields.`;
    const records = recordKinds?.map((kind) => ({
      name: `record_${kind.replaceAll("-", "_")}`,
      type: "string" as const,
    }));
    const outputs = [...(fields ?? []), ...(records ?? [])];
    return {
      ...base,
      type: "agent",
      agentId: agent,
      instructions: records?.length
        ? `${instructions}\n\nPut each kind of record in its corresponding record_ field in finish.data. Combine multiple entries as text with source references. Use an empty string for no entries. Only the current run's handoffs are available.`
        : instructions,
      access,
      ...(outputs.length ? { outputSchema: outputs } : {}),
    };
  }

  const unsupported = `"${name}" has unsupported ${kind} settings. Rebuild this step in the Flow editor.`;
  if (agent !== null || outputSchema || recordKinds?.length || instructions.trim())
    return unsupported;
  if (
    kind === "approval" &&
    approval &&
    !condition &&
    out.every((edge) => edge.label === "approved")
  ) {
    for (const edge of out) delete edge.label;
    return { ...base, type: "gate", prompt: approval.prompt };
  }
  if (
    kind === "condition" &&
    condition &&
    !approval &&
    out.every((edge) => edge.label === "true" || edge.label === "false")
  ) {
    for (const edge of out) edge.label = edge.label === "true" ? "yes" : "no";
    return {
      ...base,
      type: "condition",
      when: {
        field: `data.${condition.left.ref.path[0]}`,
        op: operations[condition.op],
        value: condition.right.value,
      },
    };
  }
  return unsupported;
}
