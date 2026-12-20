// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { Agent, FlowGraph } from "@shared/contracts";
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  Handle,
  type NodeProps,
  type OnConnect,
  type OnEdgesChange,
  type OnNodesChange,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  type ReactFlowProps,
  useNodesInitialized,
  useReactFlow,
} from "@xyflow/react";
import {
  Bot,
  Check,
  Circle,
  Flag,
  GitBranch,
  Hand,
  Repeat2,
  Scale,
  Terminal,
  Trophy,
  Users,
  X,
} from "lucide-react";
import { createContext, memo, type ReactNode, useContext, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { toastFailure } from "@/ui/failure";
import { Truncated } from "@/ui/layout";
import { statusLabel } from "@/ui/status";
import type { ReplayState } from "../replay";
import { type BlockEdge, type BlockNode, blockSummary } from "./model";
import "@xyflow/react/dist/style.css";
import "./canvas.css";

export const BLOCK_ICONS = {
  agent: Bot,
  team: Users,
  race: Trophy,
  debate: Scale,
  gate: Hand,
  condition: GitBranch,
  loop: Repeat2,
  command: Terminal,
  switch: GitBranch,
  subflow: Repeat2,
};
interface CanvasContext {
  graph: FlowGraph;
  agents: readonly Agent[];
  state?: ReplayState;
  problems: readonly string[];
  readOnly: boolean;
}
// Lookups live outside node data: changing agents or live state must never remeasure nodes.
const CanvasContext = createContext<CanvasContext | null>(null);
const BlockNodeView = memo(function BlockNodeView({ data, selected }: NodeProps<BlockNode>) {
  const context = useContext(CanvasContext);
  if (!context) return null;
  const block = data.block;
  const Icon = BLOCK_ICONS[block.type];
  const state = context.state?.blocks[block.id] ?? "pending";
  const problem = context.problems.find(
    (message) =>
      message.includes(`"${block.name}"`) ||
      message.includes(`"${block.id}"`) ||
      message.includes(`“${block.name}”`) ||
      context.graph.edges.some(
        (edge) => edge.from === block.id && message.includes(`"${edge.id}"`),
      ),
  );
  const Glyph =
    state === "done" ? Check : state === "failed" ? X : state === "blocked" ? Hand : Circle;
  return (
    <div
      className={cn(
        "flow-block",
        context.state && `flow-block-${state}`,
        selected && "flow-block-selected",
        problem && "flow-block-invalid",
      )}
      data-testid="flow-block"
      data-block-id={block.id}
      data-state={state}
    >
      <Handle type="target" position={Position.Left} isConnectable={!context.readOnly} />
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <Truncated className="font-medium text-ui">{block.name}</Truncated>
        <Truncated className="text-meta text-muted-foreground">
          {context.state?.attention[block.id]
            ? statusLabel("needs_you", context.state.attention[block.id])
            : blockSummary(block, context.agents)}
        </Truncated>
      </div>
      {context.state ? (
        <Glyph aria-label={state} className="flow-state size-4 shrink-0" />
      ) : (
        context.graph.startBlockId === block.id && (
          <Flag aria-label="Start block" className="size-3 shrink-0 text-muted-foreground" />
        )
      )}
      <Handle type="source" position={Position.Right} isConnectable={!context.readOnly} />
      {problem && (
        <span
          className="absolute top-full left-0 mt-1 w-full rounded-md bg-danger-tint px-2 py-1 text-meta text-danger-foreground"
          role="alert"
        >
          {problem}
        </span>
      )}
    </div>
  );
});

const BlockEdgeView = memo(function BlockEdgeView(props: EdgeProps<BlockEdge>) {
  const context = useContext(CanvasContext);
  const [path, x, y] = getBezierPath(props);
  const traversed = context?.state?.edges[props.id];
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        className={cn(
          "flow-edge",
          traversed && "flow-edge-traversed",
          props.selected && "flow-edge-selected",
        )}
      />
      {props.data?.label && (
        <EdgeLabelRenderer>
          <span
            className={cn(
              "flow-edge-label nodrag nopan",
              (props.data.control || props.selected || context?.readOnly) &&
                "flow-edge-label-visible",
            )}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
          >
            {props.data.label}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
const NODE_TYPES = { block: BlockNodeView };
const EDGE_TYPES = { block: BlockEdgeView };
export const FIT_OPTIONS = { padding: "12%" as const, maxZoom: 1 };
const PRO_OPTIONS = { hideAttribution: true };
interface FlowCanvasProps extends Omit<CanvasContext, "readOnly" | "problems"> {
  nodes: BlockNode[];
  edges: BlockEdge[];
  onNodesChange: OnNodesChange<BlockNode>;
  onEdgesChange: OnEdgesChange<BlockEdge>;
  onSelect: (id: string | null) => void;
  onConnect?: OnConnect;
  onNodeDragStart?: ReactFlowProps<BlockNode, BlockEdge>["onNodeDragStart"];
  onInit?: (instance: ReactFlowInstance<BlockNode, BlockEdge>) => void;
  readOnly?: boolean;
  problems?: readonly string[];
  children?: ReactNode;
}
export function FlowCanvas({
  graph,
  agents,
  state,
  problems = [],
  readOnly = false,
  children,
  onSelect,
  ...props
}: FlowCanvasProps) {
  const container = useRef<HTMLDivElement>(null);
  const initialized = useNodesInitialized();
  const { fitView } = useReactFlow<BlockNode, BlockEdge>();
  useEffect(() => {
    if (!initialized || !container.current) return;
    let frame = 0;
    // A sheet or viewport resize changes the usable canvas without changing the graph.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void fitView(FIT_OPTIONS).catch((error: unknown) =>
          toastFailure("Could not fit the canvas", error),
        );
      });
    });
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [initialized, fitView]);
  return (
    <CanvasContext value={{ graph, agents, state, problems, readOnly }}>
      <div
        ref={container}
        className="flow-canvas relative min-h-0 min-w-0 flex-1"
        data-testid="flow-canvas"
        onKeyDownCapture={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          const target = event.target;
          if (!(target instanceof HTMLElement) || !target.matches(".react-flow__node")) return;
          event.preventDefault();
          event.stopPropagation();
          onSelect(target.dataset.id ?? null);
        }}
      >
        <ReactFlow
          {...props}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodeClick={(_, node) => onSelect(node.id)}
          onPaneClick={() => onSelect(null)}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          elementsSelectable={!readOnly}
          deleteKeyCode={null}
          fitView
          fitViewOptions={FIT_OPTIONS}
          minZoom={0.05}
          maxZoom={1.5}
          proOptions={PRO_OPTIONS}
          aria-label={readOnly ? "Flow run canvas" : "Flow editor canvas"}
        >
          <Background gap={20} size={1} />
          <Controls showInteractive={false} position="bottom-left" fitViewOptions={FIT_OPTIONS} />
          {children}
        </ReactFlow>
      </div>
    </CanvasContext>
  );
}
