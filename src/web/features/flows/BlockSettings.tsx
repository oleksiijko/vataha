import type { Agent, Block, Flow, FlowEdge, FlowGraph } from "@shared/contracts";
import { blockPorts } from "@shared/flow-graph";
import { newId } from "@shared/ids";
import * as L from "@shared/limits";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { Button } from "@/ui/button";
import { CommandField, Field } from "@/ui/field";
import { IconButton } from "@/ui/icon-button";
import { fieldClass, Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { Textarea } from "@/ui/textarea";
import { BLOCK_ICONS } from "./canvas/FlowCanvas";
import { BLOCK_NAMES } from "./canvas/model";
import { OutputFields } from "./OutputFields";
import { PredicateBuilder } from "./PredicateBuilder";

export function BlockPalette({
  onAdd,
  count,
  maxSteps,
  onMaxSteps,
}: {
  onAdd: (type: Block["type"]) => void;
  count: number;
  maxSteps: number;
  onMaxSteps: (value: number) => void;
}) {
  return (
    <div className="grid gap-6 p-4">
      <div className="grid gap-3">
        <h2 className="text-title-sm">Add a block</h2>
        <div className="grid gap-1">
          {(Object.keys(BLOCK_NAMES) as Block["type"][]).map((type) => {
            const Icon = BLOCK_ICONS[type];
            return (
              <Button
                key={type}
                variant="ghost"
                className="h-12 justify-start gap-3 px-2"
                disabled={count >= L.FLOW_MAX_BLOCKS}
                onClick={() => onAdd(type)}
              >
                <span className="flex size-8 items-center justify-center rounded-md border border-border bg-surface-2">
                  <Icon />
                </span>
                {BLOCK_NAMES[type]}
                <Plus className="ml-auto text-muted-foreground" />
              </Button>
            );
          })}
        </div>
      </div>
      <NumberSetting
        id="flow-max-steps"
        label="Step limit"
        value={maxSteps}
        min={1}
        max={L.FLOW_MAX_STEPS_LIMIT}
        onChange={onMaxSteps}
      />
    </div>
  );
}
export function BlockSettings({
  block,
  graph,
  agents,
  flows,
  onChange,
  onEdges,
  onStart,
  onDelete,
  onBack,
}: {
  block: Block;
  graph: FlowGraph;
  agents: readonly Agent[];
  flows: readonly Flow[];
  onChange: (block: Block) => void;
  onEdges: (edges: FlowEdge[]) => void;
  onStart: () => void;
  onDelete: () => void;
  onBack: () => void;
}) {
  return (
    <div className="grid gap-5 p-4">
      <div className="flex items-center gap-2">
        <IconButton label="Block palette" onClick={onBack}>
          <ArrowLeft />
        </IconButton>
        <h2 className="flex-1 text-title-sm">Block settings</h2>
        <IconButton label="Delete block" onClick={onDelete}>
          <Trash2 />
        </IconButton>
      </div>
      <Field id="block-name" label="Name">
        <Input
          id="block-name"
          maxLength={L.NAME_MAX}
          value={block.name}
          onChange={(event) => onChange({ ...block, name: event.target.value })}
        />
      </Field>
      <Button
        variant="outline"
        size="sm"
        disabled={graph.startBlockId === block.id}
        onClick={onStart}
      >
        {graph.startBlockId === block.id ? "Starts here" : "Start here"}
      </Button>
      {block.type === "subflow" && (
        <>
          <Field id="subflow" label="Saved flow">
            <select
              id="subflow"
              className={`${fieldClass} h-9 min-w-0 px-2`}
              value={block.flowId}
              onChange={(event) => onChange({ ...block, flowId: event.target.value })}
            >
              <option value="">Choose a flow</option>
              {flows.map((flow) => (
                <option key={flow.id} value={flow.id}>
                  {flow.name}
                </option>
              ))}
            </select>
          </Field>
          {flows.some((flow) => flow.id === block.flowId) && (
            <Button variant="outline" asChild>
              <Link to={`/flows/${block.flowId}`}>Open flow</Link>
            </Button>
          )}
          {!flows.length && (
            <span className="text-meta text-muted-foreground">Save another flow first.</span>
          )}
        </>
      )}
      {block.type === "switch" && (
        <section className="grid gap-4" aria-label="Switch cases">
          {block.cases.map((entry, index) => (
            <div
              className="grid gap-3 border-b border-border pb-3"
              // biome-ignore lint/suspicious/noArrayIndexKey: cases are ordered editable entries
              key={index}
            >
              <Field id={`case-${index}`} label={`Case ${index + 1} label`}>
                <Input
                  id={`case-${index}`}
                  value={entry.label}
                  required
                  maxLength={L.EDGE_LABEL_MAX}
                  onChange={(event) =>
                    onChange({
                      ...block,
                      cases: block.cases.map((item, i) =>
                        i === index ? { ...item, label: event.target.value } : item,
                      ),
                    })
                  }
                />
              </Field>
              <PredicateBuilder
                value={entry.when}
                onChange={(when) =>
                  onChange({
                    ...block,
                    cases: block.cases.map((item, i) => (i === index ? { ...item, when } : item)),
                  })
                }
              />
              <Button
                variant="ghost"
                disabled={block.cases.length === 1}
                onClick={() =>
                  onChange({ ...block, cases: block.cases.filter((_, i) => i !== index) })
                }
              >
                Remove case
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            disabled={block.cases.length >= L.FLOW_SWITCH_MAX_CASES}
            onClick={() =>
              onChange({
                ...block,
                cases: [
                  ...block.cases,
                  {
                    label: `case ${block.cases.length + 1}`,
                    when: { field: "outcome", op: "==", value: "passed" },
                  },
                ],
              })
            }
          >
            Add case
          </Button>
          <span className="text-meta text-muted-foreground">
            First match wins; otherwise, default.
          </span>
        </section>
      )}
      {"instructions" in block ? (
        <OutputFields
          value={block.outputSchema ?? []}
          onChange={(outputSchema) => onChange({ ...block, outputSchema })}
        />
      ) : null}
      {block.type === "agent" && (
        <>
          <AgentPicker
            id="block-agent"
            label="Agent"
            agents={agents}
            value={block.agentId}
            onChange={(agentId) => onChange({ ...block, agentId })}
          />
          <Field id="block-access" label="Access">
            <select
              id="block-access"
              className={`${fieldClass} h-8 px-2`}
              value={block.access}
              onChange={(event) =>
                onChange({ ...block, access: event.target.value === "read" ? "read" : "write" })
              }
            >
              <option value="write">Can make changes</option>
              <option value="read">Read only</option>
            </select>
          </Field>
        </>
      )}
      {block.type === "team" && (
        <div className="grid gap-4">
          {block.members.map((member, i) => (
            <div
              className="grid gap-2 rounded-lg border border-border p-3"
              // biome-ignore lint/suspicious/noArrayIndexKey: the contract has positional entries without ids
              key={`${block.id}-${i}`}
            >
              <AgentPicker
                id={`member-${i}`}
                label={`Member ${i + 1}`}
                agents={agents}
                value={member.agentId}
                onChange={(agentId) =>
                  onChange({
                    ...block,
                    members: block.members.map((entry, n) =>
                      n === i ? { ...entry, agentId } : entry,
                    ),
                  })
                }
              />
              <Field id={`role-${i}`} label="Role">
                <Input
                  id={`role-${i}`}
                  value={member.role}
                  onChange={(event) =>
                    onChange({
                      ...block,
                      members: block.members.map((entry, n) =>
                        n === i ? { ...entry, role: event.target.value } : entry,
                      ),
                    })
                  }
                />
              </Field>
              <Field id={`access-${i}`} label="Access">
                <select
                  id={`access-${i}`}
                  className={`${fieldClass} h-8 px-2`}
                  value={member.access}
                  onChange={(event) =>
                    onChange({
                      ...block,
                      members: block.members.map((entry, n) => ({
                        ...entry,
                        access:
                          n === i
                            ? event.target.value === "write"
                              ? "write"
                              : "read"
                            : event.target.value === "write"
                              ? "read"
                              : entry.access,
                      })),
                    })
                  }
                >
                  <option value="write">Can make changes</option>
                  <option value="read">Read only</option>
                </select>
              </Field>
              <Button
                variant="ghost"
                size="sm"
                disabled={block.members.length <= L.TEAM_MIN_MEMBERS}
                onClick={() =>
                  onChange({ ...block, members: block.members.filter((_, n) => n !== i) })
                }
              >
                Remove member
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            disabled={block.members.length >= L.TEAM_MAX_MEMBERS}
            onClick={() =>
              onChange({
                ...block,
                members: [
                  ...block.members,
                  {
                    agentId: agents[0]?.id ?? "",
                    role: `Member ${block.members.length + 1}`,
                    access: "read",
                  },
                ],
              })
            }
          >
            Add member
          </Button>
        </div>
      )}
      {block.type === "race" && (
        <div className="grid gap-3">
          {block.contenders.map((contender, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the contract has positional entries without ids
            <div className="grid gap-2" key={`${block.id}-${i}`}>
              <AgentPicker
                id={`contender-${i}`}
                label={`Contender ${i + 1}`}
                agents={agents}
                value={contender.agentId}
                onChange={(agentId) =>
                  onChange({
                    ...block,
                    contenders: block.contenders.map((entry, n) => (n === i ? { agentId } : entry)),
                  })
                }
              />
              {block.contenders.length > L.RACE_MIN_CONTENDERS && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    onChange({ ...block, contenders: block.contenders.filter((_, n) => n !== i) })
                  }
                >
                  Remove contender {i + 1}
                </Button>
              )}
            </div>
          ))}
          {block.contenders.length < L.RACE_MAX_CONTENDERS && (
            <Button
              variant="outline"
              onClick={() =>
                onChange({
                  ...block,
                  contenders: [...block.contenders, { agentId: agents[0]?.id ?? "" }],
                })
              }
            >
              Add contender
            </Button>
          )}
          <Field id="race-judge" label="Who picks">
            <select
              id="race-judge"
              className={`${fieldClass} h-8 px-2`}
              value={block.judge === "user" ? "user" : "agent"}
              onChange={(event) =>
                onChange({
                  ...block,
                  judge: event.target.value === "user" ? "user" : { agentId: agents[0]?.id ?? "" },
                })
              }
            >
              <option value="user">You</option>
              <option value="agent">An agent</option>
            </select>
          </Field>
          {block.judge !== "user" && (
            <AgentPicker
              id="judge-agent"
              label="Judge"
              agents={agents}
              value={block.judge.agentId}
              onChange={(agentId) => onChange({ ...block, judge: { agentId } })}
            />
          )}
        </div>
      )}
      {block.type === "debate" && (
        <>
          <AgentPicker
            id="author"
            label="Author"
            agents={agents}
            value={block.authorAgentId}
            onChange={(authorAgentId) => onChange({ ...block, authorAgentId })}
          />
          <AgentPicker
            id="critic"
            label="Critic"
            agents={agents}
            value={block.criticAgentId}
            onChange={(criticAgentId) => onChange({ ...block, criticAgentId })}
          />
          <NumberSetting
            id="debate-rounds"
            label="At most this many rounds"
            value={block.maxRounds}
            min={L.DEBATE_MIN_ROUNDS}
            max={L.DEBATE_MAX_ROUNDS}
            onChange={(maxRounds) => onChange({ ...block, maxRounds })}
          />
        </>
      )}
      {"instructions" in block && (
        <Field id="block-instructions" label="Instructions">
          <Textarea
            id="block-instructions"
            rows={5}
            maxLength={L.INSTRUCTIONS_MAX}
            value={block.instructions}
            onChange={(event) => onChange({ ...block, instructions: event.target.value })}
          />
        </Field>
      )}
      {block.type === "gate" && (
        <Field id="gate-prompt" label="Ask for approval">
          <Textarea
            id="gate-prompt"
            rows={4}
            maxLength={L.SUMMARY_MAX}
            value={block.prompt}
            onChange={(event) => onChange({ ...block, prompt: event.target.value })}
          />
        </Field>
      )}
      {block.type === "condition" && (
        <PredicateBuilder value={block.when} onChange={(when) => onChange({ ...block, when })} />
      )}
      {block.type === "loop" && (
        <>
          <PredicateBuilder
            value={block.until}
            onChange={(until) => onChange({ ...block, until })}
          />
          <NumberSetting
            id="loop-rounds"
            label="At most this many rounds"
            min={1}
            max={L.LOOP_MAX_ROUNDS_LIMIT}
            value={block.maxRounds}
            onChange={(maxRounds) => onChange({ ...block, maxRounds })}
          />
        </>
      )}
      {block.type === "command" && (
        <>
          <CommandField
            id="block-command"
            label="Command"
            value={block.command}
            onChange={(command) => onChange({ ...block, command })}
          />
          <NumberSetting
            id="command-timeout"
            label="Time limit in seconds"
            min={L.FLOW_COMMAND_MIN_TIMEOUT_MS / 1000}
            max={L.FLOW_COMMAND_MAX_TIMEOUT_MS / 1000}
            value={block.timeoutMs / 1000}
            onChange={(seconds) => onChange({ ...block, timeoutMs: seconds * 1000 })}
          />
        </>
      )}
      <Connections key={block.id} block={block} graph={graph} onEdges={onEdges} />
    </div>
  );
}
function Connections({
  block,
  graph,
  onEdges,
}: {
  block: Block;
  graph: FlowGraph;
  onEdges: (edges: FlowEdge[]) => void;
}) {
  const [to, setTo] = useState("");
  const [label, setLabel] = useState("");
  const ports = blockPorts(block);
  const outgoing = graph.edges.filter((edge) => edge.from === block.id);
  const freePort = ports.find((port) => !outgoing.some((edge) => edge.label === port)) ?? "";
  const selectedPort = ports.includes(label) ? label : freePort;
  const canAdd =
    graph.edges.length < L.FLOW_MAX_EDGES &&
    (block.type === "agent" || ports.length
      ? ports.length === 0 || freePort !== ""
      : outgoing.length === 0);
  return (
    <section className="grid gap-3 border-t border-border pt-4" aria-label="Connections">
      <h3 className="font-medium text-ui">Ways on</h3>
      {outgoing.map((edge) => (
        <div key={edge.id} className="grid gap-2 rounded-md border border-border p-2">
          <div className="flex items-center gap-2">
            <Truncated className="min-w-0 flex-1 text-ui">
              {graph.blocks.find((entry) => entry.id === edge.to)?.name}
            </Truncated>
            <IconButton
              label={`Remove connection to ${graph.blocks.find((entry) => entry.id === edge.to)?.name}`}
              size="icon-sm"
              onClick={() => onEdges(graph.edges.filter((entry) => entry.id !== edge.id))}
            >
              <Trash2 />
            </IconButton>
          </div>
          <Field id={`edge-${edge.id}`} label="Label">
            {ports.length ? (
              <select
                id={`edge-${edge.id}`}
                className={`${fieldClass} h-8 px-2`}
                value={edge.label ?? ""}
                onChange={(event) =>
                  onEdges(
                    graph.edges.map((entry) =>
                      entry.id === edge.id ? { ...entry, label: event.target.value } : entry,
                    ),
                  )
                }
              >
                {ports.map((port) => (
                  <option key={port}>{port}</option>
                ))}
              </select>
            ) : (
              <Input
                id={`edge-${edge.id}`}
                value={edge.label ?? ""}
                maxLength={L.EDGE_LABEL_MAX}
                onChange={(event) =>
                  onEdges(
                    graph.edges.map((entry) =>
                      entry.id === edge.id ? { ...entry, label: event.target.value } : entry,
                    ),
                  )
                }
              />
            )}
          </Field>
        </div>
      ))}
      {canAdd && (
        <>
          <Field id="connect-to" label="Connect to">
            <select
              id="connect-to"
              className={`${fieldClass} h-8 px-2`}
              value={to}
              onChange={(event) => setTo(event.target.value)}
            >
              <option value="">Choose a block</option>
              {graph.blocks.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </Field>
          <Field id="connection-label" label="Label">
            {ports.length ? (
              <select
                id="connection-label"
                className={`${fieldClass} h-8 px-2`}
                value={selectedPort}
                onChange={(event) => setLabel(event.target.value)}
              >
                {ports
                  .filter((port) => !outgoing.some((edge) => edge.label === port))
                  .map((port) => (
                    <option key={port}>{port}</option>
                  ))}
              </select>
            ) : (
              <Input
                id="connection-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                maxLength={L.EDGE_LABEL_MAX}
              />
            )}
          </Field>
          <Button
            variant="outline"
            disabled={!to}
            onClick={() => {
              onEdges([
                ...graph.edges,
                { id: newId(), from: block.id, to, label: ports.length ? selectedPort : label },
              ]);
              setTo("");
              setLabel("");
            }}
          >
            Connect
          </Button>
        </>
      )}
      {!outgoing.length && (
        <span className="text-meta text-muted-foreground">Ends here unless connected.</span>
      )}
    </section>
  );
}
function NumberSetting({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const number = Number(draft ?? value);
  const invalid =
    draft !== null && (draft === "" || !Number.isInteger(number) || number < min || number > max);
  return (
    <Field
      id={id}
      label={label}
      error={invalid ? `Use a whole number from ${min} to ${max}.` : undefined}
    >
      <Input
        id={id}
        type="number"
        required
        min={min}
        max={max}
        value={draft ?? value}
        aria-invalid={invalid}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const n = Number(text);
          onChange(Number.isFinite(n) ? n : 0);
        }}
      />
    </Field>
  );
}
