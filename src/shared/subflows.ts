import type { FlowGraph } from "./contracts";
import { blockPorts, graphProblems, outgoing } from "./flow-graph";
import { autoLayout } from "./flow-layout";
import { FLOW_MAX_BLOCKS, FLOW_MAX_EDGES, FLOW_SUBFLOW_MAX_DEPTH } from "./limits";

/** Resolve references once, before any run side effects; the returned graph owns its data. */
export function expandSubflows(
  flowId: string,
  graph: FlowGraph,
  lookup: (id: string) => FlowGraph | undefined,
): FlowGraph {
  if (!graph.blocks.some((block) => block.type === "subflow")) return structuredClone(graph);
  let sequence = 0;
  let blocks = 0;
  type Exit = { id: string; label?: string };
  function expand(
    source: FlowGraph,
    path: string[],
    prefix: string,
  ): { graph: FlowGraph; exits: Exit[] } {
    const problems = graphProblems(source);
    if (problems.length) throw new Error(problems.join(" "));
    const result: FlowGraph = { ...source, blocks: [], edges: [], startBlockId: "" };
    const entries = new Map<string, string>();
    const exits = new Map<string, Exit[]>();
    for (const block of source.blocks) {
      const name = prefix ? `${prefix} › ${block.name}` : block.name;
      if (block.type === "subflow") {
        if (path.includes(block.flowId)) throw new Error(`Subflow "${name}" includes itself.`);
        if (path.length > FLOW_SUBFLOW_MAX_DEPTH)
          throw new Error(`Subflows can nest at most ${FLOW_SUBFLOW_MAX_DEPTH} levels.`);
        const child = lookup(block.flowId);
        if (!child)
          throw new Error(`The saved flow for "${name}" is missing. Choose another flow.`);
        if (!child.blocks.length) throw new Error(`Subflow "${name}" has no blocks.`);
        const expanded = expand(child, [...path, block.flowId], name);
        entries.set(block.id, expanded.graph.startBlockId);
        exits.set(block.id, expanded.exits);
        result.blocks.push(...expanded.graph.blocks);
        result.edges.push(...expanded.graph.edges);
      } else {
        if (++blocks > FLOW_MAX_BLOCKS)
          throw new Error(`Expanded flows have at most ${FLOW_MAX_BLOCKS} blocks.`);
        const id = `expanded-${++sequence}`;
        entries.set(block.id, id);
        result.blocks.push({ ...structuredClone(block), id, name });
        const ports = blockPorts(block);
        const out = outgoing(source, block.id);
        const terminalPorts = ports.filter(
          (port) => !out.some((edge) => edge.label?.trim().toLowerCase() === port),
        );
        if (ports.length)
          exits.set(
            block.id,
            terminalPorts.map((label) => ({ id, label })),
          );
        else exits.set(block.id, out.length ? [] : [{ id }]);
      }
    }
    const terminal: Exit[] = [];
    for (const block of source.blocks) {
      const out = outgoing(source, block.id);
      const tails = exits.get(block.id) ?? [];
      if (block.type !== "subflow" || out.length === 0) terminal.push(...tails);
      for (const edge of out) {
        const from =
          block.type === "subflow"
            ? tails
            : [{ id: entries.get(block.id) ?? "", label: edge.label }];
        for (const exit of from)
          result.edges.push({
            id: `expanded-edge-${++sequence}`,
            from: exit.id,
            to: entries.get(edge.to) ?? "",
            ...(exit.label === undefined ? {} : { label: exit.label }),
          });
      }
    }
    if (result.edges.length > FLOW_MAX_EDGES)
      throw new Error(`Expanded flows have at most ${FLOW_MAX_EDGES} edges.`);
    result.startBlockId = entries.get(source.startBlockId) ?? "";
    return { graph: result, exits: terminal };
  }
  const expanded = expand(graph, [flowId], "").graph;
  const problems = graphProblems(expanded);
  if (problems.length) throw new Error(problems.join(" "));
  // Each nested canvas starts at its own origin. Reusing those coordinates hides steps.
  return autoLayout(expanded);
}
