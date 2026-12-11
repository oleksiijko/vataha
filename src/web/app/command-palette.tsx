import { FolderPlus, Keyboard, Monitor, Moon, Plus, Sun } from "lucide-react";
import { useNavigate } from "react-router";
import { useCurrentProject } from "@/lib/current-project";
import { useAgents, useFlows, useRooms, useTasks } from "@/lib/data";
import { THEME_LABELS, type ThemePreference, useTheme } from "@/lib/theme";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/ui/command";
import { AgentAvatar } from "@/ui/identity";
import { StatusGlyph } from "@/ui/status";
import { openAddProject, openNewTask } from "./dialog-store";
import { ALL_NAV, navShortcut, SHORTCUTS } from "./nav";
import { useRegisteredPageCommands } from "./page-commands";

const THEME_ICON = { auto: Monitor, dark: Moon, light: Sun } as const;

type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShowShortcuts: () => void;
};

/**
 * ⌘K: create a task or project, go anywhere, switch the theme, find a task, agent, flow or
 * room.
 */
export function CommandPalette({ open, onOpenChange, onShowShortcuts }: CommandPaletteProps) {
  const navigate = useNavigate();
  const { preference, setPreference } = useTheme();
  const tasks = useTasks().data ?? [];
  const agents = useAgents().data ?? [];
  const flows = useFlows().data ?? [];
  const rooms = useRooms().data ?? [];
  const project = useCurrentProject();
  const pageCommands = useRegisteredPageCommands();
  const pageGroups = [...new Set(pageCommands.map((command) => command.group))];

  const run = (action: () => void) => {
    onOpenChange(false);
    action();
  };
  const go = (to: string) => run(() => navigate(to));

  return (
    <CommandDialog title="Command palette" open={open} onOpenChange={onOpenChange}>
      <Command loop>
        <CommandInput placeholder="Search or jump to…" />
        <CommandList>
          <CommandEmpty>Nothing matches.</CommandEmpty>
          {pageGroups.map((group) => (
            <CommandGroup key={group} heading={group}>
              {pageCommands
                .filter((command) => command.group === group)
                .map((command) => (
                  <CommandItem
                    key={command.id}
                    value={`${group} ${command.label}`}
                    onSelect={() => run(command.run)}
                  >
                    {command.icon && <command.icon />}
                    {command.label}
                    {command.shortcut && <CommandShortcut>{command.shortcut}</CommandShortcut>}
                  </CommandItem>
                ))}
            </CommandGroup>
          ))}
          <CommandGroup heading="Actions">
            <CommandItem value="New task" onSelect={() => run(() => openNewTask())}>
              <Plus />
              New task
              <CommandShortcut>{SHORTCUTS.newTask}</CommandShortcut>
            </CommandItem>
            <CommandItem value="Add project" onSelect={() => run(openAddProject)}>
              <FolderPlus />
              Add project
            </CommandItem>
            <CommandItem value="New room" onSelect={() => go("/rooms?new=1")}>
              <Plus />
              New room
            </CommandItem>
            <CommandItem value="New agent" onSelect={() => go("/agents?new=1")}>
              <Plus />
              New agent
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="Go to">
            {project && (
              <>
                <CommandItem
                  value="Go to Project notes"
                  onSelect={() => go(`/projects/${project.id}`)}
                >
                  Project notes
                </CommandItem>
                <CommandItem
                  value="Go to Rules and limits"
                  onSelect={() => go(`/projects/${project.id}?view=rules`)}
                >
                  Rules
                </CommandItem>
              </>
            )}
            {ALL_NAV.map((entry) => (
              <CommandItem
                key={entry.to}
                value={`Go to ${entry.label}`}
                onSelect={() => go(entry.to)}
              >
                <entry.icon />
                Go to {entry.label}
                <CommandShortcut>{navShortcut(entry)}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
          {tasks.length > 0 && (
            <CommandGroup heading="Tasks">
              {tasks.map((task) => (
                <CommandItem
                  key={task.id}
                  value={`task ${task.id} ${task.title}`}
                  onSelect={() => go(`/tasks/${task.id}`)}
                >
                  <StatusGlyph status={task.status} attention={task.attention} />
                  <span className="truncate">{task.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {agents.length > 0 && (
            <CommandGroup heading="Agents">
              {agents.map((agent) => (
                <CommandItem
                  key={agent.id}
                  value={`agent ${agent.id} ${agent.name}`}
                  onSelect={() => go(`/agents?agent=${agent.id}`)}
                >
                  <AgentAvatar name={agent.name} color={agent.color} size="sm" />
                  <span className="truncate">{agent.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {flows.length > 0 && (
            <CommandGroup heading="Flows">
              {flows.map((flow) => (
                <CommandItem
                  key={flow.id}
                  value={`flow ${flow.id} ${flow.name}`}
                  onSelect={() => go(`/flows/${flow.id}`)}
                >
                  <span className="truncate">{flow.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {rooms.length > 0 && (
            <CommandGroup heading="Rooms">
              {rooms.map((room) => (
                <CommandItem
                  key={room.id}
                  value={`room ${room.id} ${room.name}`}
                  onSelect={() => go(`/rooms/${room.id}`)}
                >
                  <span className="truncate">{room.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup heading="Theme">
            {(Object.keys(THEME_LABELS) as ThemePreference[]).map((theme) => {
              const Icon = THEME_ICON[theme];
              return (
                <CommandItem
                  key={theme}
                  value={`Theme ${THEME_LABELS[theme]}`}
                  onSelect={() => run(() => setPreference(theme))}
                >
                  <Icon />
                  Switch theme to {THEME_LABELS[theme]}
                  {preference === theme && <CommandShortcut>Current</CommandShortcut>}
                </CommandItem>
              );
            })}
          </CommandGroup>
          <CommandGroup heading="Help">
            <CommandItem value="Keyboard shortcuts" onSelect={() => run(onShowShortcuts)}>
              <Keyboard />
              Keyboard shortcuts
              <CommandShortcut>{SHORTCUTS.help}</CommandShortcut>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
