// Ready flows (docs/ARCHITECTURE.md, section 10): each template is a function from the
// agents chosen for its roles to a FlowGraph, which is saved as an ordinary flow through
// `POST /api/flows`.

import type { Block, FlowEdge, FlowGraph } from "./contracts";
import { FLOW_COMMAND_DEFAULT_TIMEOUT_MS, FLOW_DEFAULT_MAX_STEPS } from "./limits";

const STEP_X = 280;

const place = (i: number, row = 0) => ({ x: i * STEP_X, y: row * 160 });

const edge = (from: string, to: string, label?: string): FlowEdge => ({
  id: `${from}-${to}${label ? `-${label}` : ""}`,
  from,
  to,
  ...(label ? { label } : {}),
});

function graph(blocks: Block[], edges: FlowEdge[], maxSteps = FLOW_DEFAULT_MAX_STEPS): FlowGraph {
  return { blocks, edges, startBlockId: blocks[0]?.id ?? "", maxSteps };
}

/** A planner reads and plans, a builder implements, a reviewer reads and reports. */
export function planBuildReview(agents: {
  planner: string;
  builder: string;
  reviewer: string;
}): FlowGraph {
  return graph(
    [
      {
        id: "plan",
        name: "Plan",
        position: place(0),
        type: "agent",
        agentId: agents.planner,
        access: "read",
        instructions:
          "Read the code that the goal touches and write a short plan: the files to change, the order, and how the result will be checked. Change nothing.",
      },
      {
        id: "build",
        name: "Build",
        position: place(1),
        type: "agent",
        agentId: agents.builder,
        access: "write",
        instructions:
          "Implement the plan handed over to you. Commit your work, run the project's checks, and say what you changed.",
      },
      {
        id: "review",
        name: "Review",
        position: place(2),
        type: "agent",
        agentId: agents.reviewer,
        access: "read",
        instructions:
          "Review the changes against the goal and the plan. Report what is good, what is wrong, and what is missing. Change nothing.",
      },
    ],
    [edge("plan", "build"), edge("build", "review")],
  );
}

/**
 * A builder implements; the check command runs; a failure goes back to the builder with
 * the output; a pass waits for the user's approval.
 */
export function buildCheckApprove(
  agents: { builder: string },
  options: { checkCommand: string },
): FlowGraph {
  return graph(
    [
      {
        id: "build",
        name: "Build",
        position: place(0),
        type: "agent",
        agentId: agents.builder,
        access: "write",
        instructions:
          "Implement the goal, or fix what the check reported if its output was handed over to you. Commit your work and say what you changed.",
      },
      {
        id: "check",
        name: "Check",
        position: place(1),
        type: "command",
        command: options.checkCommand,
        timeoutMs: FLOW_COMMAND_DEFAULT_TIMEOUT_MS,
      },
      {
        id: "approve",
        name: "Approve",
        position: place(2),
        type: "gate",
        prompt: "The checks pass. Look at the changes and approve them, or stop the run.",
      },
    ],
    [edge("build", "check"), edge("check", "approve", "ok"), edge("check", "build", "failed")],
  );
}

/** Two agents, normally on different engines, do the same job; the user or a judge picks. */
export function raceTwoModels(agents: {
  first: string;
  second: string;
  judge?: string;
}): FlowGraph {
  return graph(
    [
      {
        id: "race",
        name: "Race",
        position: place(0),
        type: "race",
        contenders: [{ agentId: agents.first }, { agentId: agents.second }],
        judge: agents.judge ? { agentId: agents.judge } : "user",
        instructions: "Implement the goal. Commit your work and say what you changed and why.",
      },
    ],
    [],
  );
}

/** Researchers explore together, read-only, in one room; a writer turns their notes into a report. */
export function researchInParallel(agents: { researchers: string[]; writer: string }): FlowGraph {
  return graph(
    [
      {
        id: "research",
        name: "Research",
        position: place(0),
        type: "team",
        instructions:
          "Research the goal. Split the questions between you through the room, read sources and code, and report your findings with where they come from. Change nothing.",
        members: agents.researchers.map((agentId, i) => ({
          agentId,
          role: `researcher ${i + 1}`,
          access: "read" as const,
        })),
      },
      {
        id: "write",
        name: "Write up",
        position: place(1),
        type: "agent",
        agentId: agents.writer,
        access: "write",
        instructions:
          "Write the findings handed over to you up as one report in the project (a Markdown file), with the open questions at the end. Commit it.",
      },
    ],
    [edge("research", "write")],
  );
}

/** Share the evidence in the run's Room without waking another Task. */
export function decisionRoom(agents: {
  advocate: string;
  skeptic: string;
  moderator: string;
}): FlowGraph {
  const report =
    "Use the language of the goal. Read only. No edits, network or external actions. " +
    "If room tools are available, call room_members for the current revision before each room_read or room_post. " +
    "Post one concise message with your role and evidence using room_post without recipients. " +
    "If the revision changed, refresh it and retry the refused operation. Never wait for replies. Include your findings in finish even if the room is unavailable.";
  return graph(
    [
      {
        id: "perspectives",
        name: "Two perspectives",
        position: place(0),
        type: "team",
        instructions: `Inspect the relevant project files. Cite a concrete example and a file. ${report}`,
        members: [
          {
            agentId: agents.advocate,
            role: "Advocate — propose the smallest useful change and show who benefits",
            access: "read",
          },
          {
            agentId: agents.skeptic,
            role: "Skeptic — find a counterexample or regression and give the expected behavior",
            access: "read",
          },
        ],
      },
      {
        id: "decision",
        name: "Decision and test",
        position: place(1),
        type: "agent",
        agentId: agents.moderator,
        access: "read",
        instructions:
          "Moderate the decision. Read both handoffs and the room. Resolve the disagreement or say what is still unknown. " +
          "Give one decision, the trade-off, and a specific acceptance test with input and expected result. " +
          "Include the decision and test in your room post and in finish.data. " +
          report,
        outputSchema: [
          { name: "decision", type: "string" },
          { name: "acceptanceTest", type: "string" },
        ],
      },
    ],
    [edge("perspectives", "decision")],
  );
}

/** The templates as the UI and the setup chat list them. */
export const FLOW_TEMPLATES = [
  {
    id: "plan-build-review",
    name: "Plan, build, review",
    description: "A planner plans, a builder implements, a reviewer checks the result.",
    roles: ["planner", "builder", "reviewer"],
  },
  {
    id: "build-check-approve",
    name: "Build, check, approve",
    description: "A builder implements until a check command passes; then you approve.",
    roles: ["builder"],
  },
  {
    id: "race-two-models",
    name: "Race two models",
    description: "Two agents do the same job in separate worktrees; the best result is kept.",
    roles: ["first", "second"],
  },
  {
    id: "research-in-parallel",
    name: "Research in parallel",
    description: "Read-only researchers work together in a room; a writer makes the report.",
    roles: ["researchers", "writer"],
  },
  {
    id: "decision-room",
    name: "Decision room",
    description:
      "Two agents argue for and against a change. A moderator posts a decision and a test. Read-only.",
    roles: ["advocate", "skeptic", "moderator"],
  },
] as const;
