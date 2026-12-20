import type { Task } from "@shared/contracts";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import { useTasks } from "@/lib/data";
import { useInboxCount } from "@/lib/inbox";
import { notifySystem, useNotifications } from "@/lib/notify";
import { statusLabel } from "@/ui/status";

/** "(2) Vataha" while two tasks need the user. */
export function useDocumentTitleCount(): void {
  const count = useInboxCount();
  useEffect(() => {
    document.title = count > 0 ? `(${count}) Vataha` : "Vataha";
  }, [count]);
}

/**
 * When a task starts needing the user: a system notification if the window is not
 * focused, otherwise a toast unless the user is already looking at that task. Both land
 * on the task. Tasks already waiting when the app loads do not announce themselves.
 * Optional review alerts are background-only and skip intermediate work in a Flow.
 */
export function useAttentionAlerts(): void {
  const tasks = useTasks().data;
  const navigate = useNavigate();
  const { reviews } = useNotifications();
  const { pathname } = useLocation();
  const seen = useRef<Map<string, Task["status"]> | null>(null);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  useEffect(() => {
    if (!tasks) return;
    const previous = seen.current;
    seen.current = new Map(tasks.map((task) => [task.id, task.status]));
    if (!previous) return;
    for (const task of tasks) {
      const before = previous.get(task.id);
      const review =
        reviews &&
        before === "working" &&
        task.status === "review" &&
        task.parentTaskId === null &&
        task.archivedAt === null;
      const needsUser = task.status === "needs_you" && before !== "needs_you";
      if (!review && !needsUser) continue;
      const path = `/tasks/${task.id}`;
      const what = review ? "Ready for review" : statusLabel(task.status, task.attention);
      const open = () => navigate(path);
      void notifySystem(task.title, { body: what, tag: task.id, onClick: open }).then((shown) => {
        if (shown || review || pathRef.current === path) return;
        toast(task.title, {
          id: task.id,
          description: what,
          action: { label: "Open", onClick: open },
        });
      });
    }
  }, [tasks, navigate, reviews]);
}
