import { Navigate, type RouteObject } from "react-router";
import { AdvisorPage } from "@/features/advisor/AdvisorPage";
import { AgentsPage } from "@/features/agents/AgentsPage";
import { ArchivedPage } from "@/features/board/ArchivedPage";
import { BoardPage } from "@/features/board/BoardPage";
import { FloorPage } from "@/features/floor/FloorPage";
import { FlowsPage } from "@/features/flows/FlowsPage";
import { HomePage } from "@/features/home/HomePage";
import { InboxPage } from "@/features/inbox/InboxPage";
import { ProjectPage } from "@/features/project/ProjectPage";
import { RoomPage } from "@/features/room/RoomPage";
import { RoomsPage } from "@/features/rooms/RoomsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { TaskSkeleton } from "@/features/task/skeletons";
import { WorktreesPage } from "@/features/worktrees/WorktreesPage";
import { ListSkeleton } from "@/ui/states";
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
      { path: "worktrees", element: <WorktreesPage /> },
      { path: "board", element: <BoardPage /> },
      { path: "floor", element: <FloorPage />, handle: { rail: true } },
      { path: "board/archived", element: <ArchivedPage /> },
      // Load the task chat and graph editor only on screens that need them.
      {
        path: "tasks/:taskId",
        HydrateFallback: TaskSkeleton,
        lazy: async () => ({ Component: (await import("@/features/task/TaskPage")).TaskPage }),
      },
      { path: "rooms", element: <RoomsPage /> },
      { path: "rooms/:roomId", element: <RoomPage /> },
      { path: "flows", element: <FlowsPage /> },
      {
        path: "flows/:flowId",
        handle: { rail: true },
        HydrateFallback: ListSkeleton,
        lazy: async () => ({ Component: (await import("@/features/flow/FlowPage")).FlowPage }),
      },
      {
        path: "flow-runs/:runId",
        handle: { rail: true },
        HydrateFallback: ListSkeleton,
        lazy: async () => ({
          Component: (await import("@/features/flow-run/FlowRunPage")).FlowRunPage,
        }),
      },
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
