// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { FlowGraph } from "./contracts";

export const BLOCK_WIDTH = 240;
export const BLOCK_HEIGHT = 56;

/** Layer a spanning forest; revisiting a cycle never adds another rank. */
export function autoLayout(
  graph: FlowGraph,
  measured?: ReadonlyMap<string, { width: number; height: number }>,
): FlowGraph {
  const ranks = new Map<string, number>();
  const ids = new Set(graph.blocks.map((block) => block.id));
  for (const root of [graph.startBlockId, ...ids]) {
    if (!ids.has(root) || ranks.has(root)) continue;
    const queue = [root];
    ranks.set(root, 0);
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      if (!id) continue;
      for (const edge of graph.edges.filter((edge) => edge.from === id)) {
        if (!ids.has(edge.to) || ranks.has(edge.to)) continue;
        ranks.set(edge.to, (ranks.get(id) ?? 0) + 1);
        queue.push(edge.to);
      }
    }
  }
  const widths = new Map<number, number>();
  for (const block of graph.blocks) {
    const rank = ranks.get(block.id) ?? 0;
    widths.set(
      rank,
      Math.max(widths.get(rank) ?? BLOCK_WIDTH, measured?.get(block.id)?.width ?? BLOCK_WIDTH),
    );
  }
  const heights = new Map<number, number>();
  return {
    ...graph,
    blocks: graph.blocks.map((block) => {
      const rank = ranks.get(block.id) ?? 0;
      let x = 0;
      for (let i = 0; i < rank; i++) x += (widths.get(i) ?? BLOCK_WIDTH) + 100;
      const y = heights.get(rank) ?? 0;
      heights.set(
        rank,
        y + Math.max(BLOCK_HEIGHT, measured?.get(block.id)?.height ?? BLOCK_HEIGHT) + 56,
      );
      return { ...block, position: { x, y } };
    }),
  };
}
