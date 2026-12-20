import type { Task, TaskStatus } from "@shared/contracts";
import {
  ChevronsUpDown,
  Inbox,
  Keyboard,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
} from "lucide-react";
import type * as React from "react";
import { Link, NavLink } from "react-router";
import { setCurrentProjectId, useCurrentProject } from "@/lib/current-project";
import { useProjects, useStateQuery, useTasks } from "@/lib/data";
import { useInboxCount } from "@/lib/inbox";
import { useLiveStatus } from "@/lib/live";
import { useMediaQuery } from "@/lib/media";
import { hasUnread } from "@/lib/task-read";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { IconButton } from "@/ui/icon-button";
import { VatahaMark } from "@/ui/identity";
import { Kbd } from "@/ui/kbd";
import { Truncated } from "@/ui/layout";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { ListSkeleton } from "@/ui/states";
import { needsYouEdge, StatusGlyph } from "@/ui/status";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { UnreadMarker } from "@/ui/unread";
import { openAddProject } from "./dialog-store";
import { ALL_NAV, FOOTER_NAV, MAIN_NAV, type NavEntry, navShortcut, SHORTCUTS } from "./nav";

type SidebarProps = {
  /** The 56 px icon rail instead of the 240 px sidebar. */
  rail: boolean;
  onToggle: () => void;
  onSearch: () => void;
  onShortcuts: () => void;
  /** Open Advisor tips, shown muted beside Advisor; nothing when 0 or undefined. */
  tipCount?: number;
};

/** DESIGN.md section 4: switcher, navigation, the Active groups, then Agents and Settings. */
export function Sidebar({ rail, onToggle, onSearch, onShortcuts, tipCount }: SidebarProps) {
  const inboxCount = useInboxCount();
  const phone = useMediaQuery("(max-width: 767px)");
  const search = (
    <IconButton label="Search and commands" shortcut={SHORTCUTS.palette} onClick={onSearch}>
      <Search />
    </IconButton>
  );
  if (phone) {
    return (
      <nav aria-label="Main" className="flex h-12 shrink-0 items-center gap-1 px-2">
        <DropdownMenu
          open={!rail}
          onOpenChange={(open) => {
            if (open === rail) onToggle();
          }}
        >
          <DropdownMenuTrigger asChild>
            <IconButton label="Navigation">
              <Menu />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            {ALL_NAV.map(({ to, label, icon: Icon }) => (
              <DropdownMenuItem key={to} asChild className="h-10">
                <NavLink to={to} end={to === "/"} className="aria-[current=page]:bg-accent">
                  <Icon />
                  {label}
                  {to === "/inbox" && !!inboxCount && (
                    <span className="ml-auto text-warning-foreground">{inboxCount}</span>
                  )}
                </NavLink>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex min-w-0 flex-1">
          <ProjectSwitcher rail={false} />
        </div>
        {!!inboxCount && (
          <Link
            to="/inbox"
            aria-label={`Inbox, ${inboxCount} need you`}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md bg-warning-tint px-2 text-ui text-warning-foreground"
          >
            <Inbox className="size-4" aria-hidden />
            {inboxCount}
          </Link>
        )}
        <ul>
          <ConnectionRow rail />
        </ul>
        {search}
      </nav>
    );
  }
  return (
    <nav
      aria-label="Main"
      data-rail={rail ? "" : undefined}
      className={cn(
        "flex h-full shrink-0 flex-col gap-3 overflow-y-auto py-2 pl-2 transition-[width] duration-180 ease-panel",
        rail ? "w-14 pr-0" : "w-60 pr-2",
      )}
    >
      <div
        className={cn(
          "flex h-9 shrink-0 items-center gap-2",
          rail ? "justify-center pr-2" : "pl-1.5",
        )}
      >
        {!rail && (
          <>
            <VatahaMark className="size-6" />
            <span className="mr-auto text-body font-semibold tracking-tight">Vataha</span>
          </>
        )}
        <IconButton
          label={rail ? "Expand sidebar" : "Collapse sidebar"}
          shortcut={SHORTCUTS.sidebar}
          onClick={onToggle}
          data-testid="sidebar-toggle"
        >
          {rail ? <PanelLeftOpen /> : <PanelLeftClose />}
        </IconButton>
      </div>
      <ProjectSwitcher rail={rail} />
      {rail ? (
        <div className="flex justify-center pr-2">{search}</div>
      ) : (
        <Button
          variant="ghost"
          aria-label="Search and commands"
          className="justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground"
          onClick={onSearch}
        >
          <Search aria-hidden />
          <span className="min-w-0 truncate">Search</span>
          <Kbd aria-hidden className="ml-auto">
            {SHORTCUTS.palette}
          </Kbd>
        </Button>
      )}
      <ul className="flex flex-col gap-0.5 border-t border-border pt-3">
        {MAIN_NAV.map((entry) => (
          <li key={entry.to}>
            <NavRow entry={entry} rail={rail} inboxCount={inboxCount} />
          </li>
        ))}
      </ul>
      {rail ? <div className="flex-1" /> : <ActiveGroups />}
      <ul className="flex flex-col gap-0.5 border-t border-border pt-3">
        {FOOTER_NAV.map((entry) => (
          <li key={entry.to}>
            <NavRow entry={entry} rail={rail} tipCount={tipCount} />
          </li>
        ))}
        <ConnectionRow rail={rail} />
        {!rail && (
          <li>
            <Button
              variant="ghost"
              onClick={onShortcuts}
              className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground"
            >
              <Keyboard aria-hidden />
              <span className="min-w-0 truncate">Keyboard shortcuts</span>
              <Kbd aria-hidden className="ml-auto">
                {SHORTCUTS.help}
              </Kbd>
            </Button>
          </li>
        )}
      </ul>
    </nav>
  );
}

const rowClass =
  "group flex h-8 items-center gap-2 rounded-md px-2 text-ui text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]";

/**
 * A navigation row. Inbox carries the needs-you count in warning; Advisor its open tips,
 * muted, because tips are never urgent. Neither shows at zero.
 */
function NavRow({
  entry,
  rail,
  tipCount,
  inboxCount,
}: {
  entry: NavEntry;
  rail: boolean;
  tipCount?: number;
  inboxCount?: number;
}) {
  const urgent = entry.to === "/inbox";
  const raw = urgent ? (inboxCount ?? 0) : entry.to === "/advisor" ? (tipCount ?? 0) : 0;
  const count = raw > 0 ? raw : null;
  const countLabel = urgent ? `${count} need you` : `${count} open tips`;
  const Icon = entry.icon;
  const link = (
    <NavLink
      to={entry.to}
      end={entry.to === "/"}
      aria-label={rail ? (count ? `${entry.label}, ${countLabel}` : entry.label) : undefined}
      className={cn(rowClass, rail && "relative mr-2 justify-center px-0")}
    >
      <Icon />
      {!rail && <Truncated className="min-w-0 flex-1">{entry.label}</Truncated>}
      {count !== null &&
        (rail ? (
          urgent && (
            <span
              aria-hidden
              className="absolute top-1.5 right-2 size-1.5 rounded-full bg-warning"
            />
          )
        ) : (
          <span
            data-testid={urgent ? "inbox-count" : "tip-count"}
            className={cn(
              "min-w-5 rounded-sm px-1 text-center font-medium text-meta tabular-nums",
              urgent ? "bg-warning-tint text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {count}
            <span className="sr-only"> {urgent ? "need you" : "open tips"}</span>
          </span>
        ))}
    </NavLink>
  );
  if (!rail) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">
        {entry.label}
        {count !== null && ` · ${count}`}
        <Kbd>{navShortcut(entry)}</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function ProjectSwitcher({ rail }: { rail: boolean }) {
  const query = useProjects();
  const projects = query.data ?? [];
  const current = useCurrentProject();
  // Not "No project" before the state says so.
  if (query.isPending) {
    return (
      <div
        role="status"
        aria-label="Loading projects"
        className="flex h-9 items-center gap-2 px-1.5"
      >
        <Skeleton className="size-6 shrink-0" />
        {!rail && <Skeleton className="h-3 flex-1" />}
      </div>
    );
  }
  const name = current?.name ?? "No project";
  const initial = Array.from(name)[0]?.toUpperCase() ?? "?";

  const trigger = (
    <DropdownMenuTrigger
      aria-label={`Project: ${name}`}
      className={cn(
        "flex h-10 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-2 max-md:max-w-full text-ui transition-colors hover:bg-accent data-[state=open]:bg-accent",
        rail && "mr-2 justify-center border-transparent bg-transparent px-0",
      )}
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent font-semibold text-meta">
        {initial}
      </span>
      {!rail && (
        <>
          <Truncated className="min-w-0 flex-1 text-left font-medium">{name}</Truncated>
          <ChevronsUpDown className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
        </>
      )}
    </DropdownMenuTrigger>
  );

  return (
    <DropdownMenu>
      {rail ? (
        <Tooltip>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side="right">{name}</TooltipContent>
        </Tooltip>
      ) : (
        trigger
      )}
      <DropdownMenuContent align="start" className="w-56">
        {projects.length > 0 && (
          <>
            <DropdownMenuLabel>Projects</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={current?.id} onValueChange={setCurrentProjectId}>
              {projects.map((project) => (
                <DropdownMenuRadioItem key={project.id} value={project.id}>
                  <Truncated>{project.name}</Truncated>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {current && (
          <DropdownMenuItem asChild>
            <Link to={`/projects/${current.id}`}>Project notes</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={openAddProject}>
          <Plus />
          Add project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ACTIVE_GROUPS: readonly { status: TaskStatus; label: string }[] = [
  { status: "needs_you", label: "Needs you" },
  { status: "working", label: "Working" },
  { status: "review", label: "Review" },
];

/** Tasks of the current project grouped by what they need; empty groups are not rendered. */
function ActiveGroups() {
  const state = useStateQuery();
  const tasks = useTasks().data ?? [];
  const project = useCurrentProject();
  const mine = tasks.filter(
    (task) => task.archivedAt === null && (!project || task.projectId === project.id),
  );
  const groups = ACTIVE_GROUPS.map((group) => ({
    ...group,
    tasks: mine
      .filter((task) => task.status === group.status)
      .sort((a, b) => b.updatedAt - a.updatedAt),
  })).filter((group) => group.tasks.length > 0);

  return (
    <ScrollArea className="-mr-2 min-h-0 flex-1 pr-2">
      {state.isPending ? (
        <ListSkeleton rows={4} />
      ) : (
        groups.map((group) => (
          <section key={group.status} aria-label={group.label} className="mb-3">
            <h2 className="flex h-7 items-center gap-1.5 px-2 text-label text-muted-foreground">
              {group.label}{" "}
              <span aria-hidden className="tabular-nums">
                {group.tasks.length}
              </span>
            </h2>
            <ul className="flex flex-col gap-0.5 border-t border-border pt-3">
              {group.tasks.map((task) => (
                <li key={task.id}>
                  <TaskRow task={task} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </ScrollArea>
  );
}

function TaskRow({ task }: { task: Task }) {
  return (
    <NavLink
      to={`/tasks/${task.id}`}
      className={cn(
        rowClass,
        "relative text-foreground",
        task.status === "needs_you" && needsYouEdge,
      )}
    >
      <StatusGlyph status={task.status} attention={task.attention} />
      <Truncated className="min-w-0 flex-1">{task.title}</Truncated>
      <UnreadMarker unread={hasUnread(task)} />
    </NavLink>
  );
}

/** Shown only while the core cannot be reached (DESIGN.md: honest state). */
function ConnectionRow({ rail }: { rail: boolean }) {
  const live = useLiveStatus();
  if (live !== "reconnecting") return null;
  const dot = <span aria-hidden className="size-2 shrink-0 rounded-full bg-danger" />;
  const label = "Can't reach Vataha";
  const content: React.ReactNode = rail ? (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the tooltip opens from the keyboard */}
        <span tabIndex={0} className="flex h-8 items-center justify-center pr-2">
          {dot}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{label} · reconnecting</TooltipContent>
    </Tooltip>
  ) : (
    <span className="flex h-8 items-center gap-2 px-2 text-ui text-danger-foreground">
      {dot}
      {label}
    </span>
  );
  return (
    <li role="status" aria-label={`${label}, reconnecting`} data-testid="connection-indicator">
      {content}
    </li>
  );
}
