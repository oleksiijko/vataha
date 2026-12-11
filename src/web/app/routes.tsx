import { Navigate, type RouteObject } from "react-router";
import { AdvisorPage } from "@/features/advisor/AdvisorPage";
import { AgentsPage } from "@/features/agents/AgentsPage";
import { BoardPage } from "@/features/board/BoardPage";
import { FloorPage } from "@/features/floor/FloorPage";
import { FlowPage } from "@/features/flow/FlowPage";
import { FlowRunPage } from "@/features/flow-run/FlowRunPage";
import { FlowsPage } from "@/features/flows/FlowsPage";
import { HomePage } from "@/features/home/HomePage";
import { InboxPage } from "@/features/inbox/InboxPage";
import { ProjectPage } from "@/features/project/ProjectPage";
import { RoomPage } from "@/features/room/RoomPage";
import { RoomsPage } from "@/features/rooms/RoomsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { TaskSkeleton } from "@/features/task/skeletons";
import { Shell } from "./shell";

/**
 * Every screen. A route with `handle: { rail: true }` shows the sidebar as the icon rail.
 * `/__preview` exists only in dev builds: the condition is a build-time constant, so the
 * production bundle contains neither the route nor its code.
 */
export const routes: RouteObject[] = [
  {
    element: <Shell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "inbox", element: <InboxPage /> },
      { path: "board", element: <BoardPage /> },
      { path: "floor", element: <FloorPage />, handle: { rail: true } },
      // Loaded on first visit: it carries the Markdown renderer, which no other screen needs.
      {
        path: "tasks/:taskId",
        HydrateFallback: TaskSkeleton,
        lazy: async () => ({ Component: (await import("@/features/task/TaskPage")).TaskPage }),
      },
      { path: "rooms", element: <RoomsPage /> },
      { path: "rooms/:roomId", element: <RoomPage /> },
      { path: "flows", element: <FlowsPage /> },
      { path: "flows/:flowId", element: <FlowPage />, handle: { rail: true } },
      { path: "flow-runs/:runId", element: <FlowRunPage />, handle: { rail: true } },
      { path: "agents", element: <AgentsPage /> },
      { path: "advisor", element: <AdvisorPage /> },
      { path: "projects/:projectId", element: <ProjectPage /> },
      { path: "settings", element: <SettingsPage /> },
    ],
  },
  ...(import.meta.env.DEV
    ? [
        {
          path: "__preview",
          lazy: async () => ({ Component: (await import("./preview/preview-page")).PreviewPage }),
        },
      ]
    : []),
  { path: "*", element: <Navigate to="/" replace /> },
];
