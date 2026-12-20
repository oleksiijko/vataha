import type { AgentColor, Attention, TaskStatus } from "@shared/contracts";
import { Copy, MoreHorizontal, Pause, Pencil, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { THEME_LABELS, type ThemePreference, useTheme } from "@/lib/theme";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/ui/card";
import { Checkbox } from "@/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Hint, Term } from "@/ui/help";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar, EngineGlyph } from "@/ui/identity";
import { Input } from "@/ui/input";
import { Kbd } from "@/ui/kbd";
import { InsetPanel, PageHeader, PropertyRow } from "@/ui/layout";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";
import { Segmented } from "@/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Separator } from "@/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/ui/sheet";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { LiveLine, needsYouEdge, StatusGlyph, statusLabel } from "@/ui/status";
import { Switch } from "@/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { Textarea } from "@/ui/textarea";
import { CommandPalette } from "../command-palette";
import { ShortcutsDialog } from "../shortcuts";
import { Sidebar } from "../sidebar";
import { SampleData } from "./sample-provider";

const THEME_OPTIONS = [
  { value: "auto", label: THEME_LABELS.auto },
  { value: "dark", label: THEME_LABELS.dark },
  { value: "light", label: THEME_LABELS.light },
] as const satisfies readonly { value: ThemePreference; label: string }[];

/** Dev-only catalogue at /__preview: tokens, every primitive, a sidebar with sample tasks. */
export function PreviewPage() {
  const [rail, setRail] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const { preference, setPreference } = useTheme();
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background md:flex-row">
      <SampleData>
        <Sidebar
          rail={rail}
          onToggle={() => setRail((r) => !r)}
          tipCount={3}
          onSearch={() => setPalette(true)}
          onShortcuts={() => setHelp(true)}
        />
        <CommandPalette
          open={palette}
          onOpenChange={setPalette}
          onShowShortcuts={() => setHelp(true)}
        />
        <ShortcutsDialog open={help} onOpenChange={setHelp} />
      </SampleData>
      <div className="flex min-w-0 flex-1 py-2 pr-2">
        <InsetPanel>
          <PageHeader
            title="Design preview"
            action={
              <Segmented
                label="Theme"
                value={preference}
                onValueChange={setPreference}
                options={THEME_OPTIONS}
              />
            }
          />
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto flex max-w-4xl flex-col gap-10 px-6 py-8">
              <TypeScale />
              <Colours />
              <Elevation />
              <Statuses />
              <Controls />
              <Layers />
              <Identity />
              <States />
            </div>
          </ScrollArea>
        </InsetPanel>
      </div>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4" aria-label={title}>
      <h2 className="flex items-center gap-2 text-title-sm">
        {title}
        {hint && <Hint label={`About ${title.toLowerCase()}`}>{hint}</Hint>}
      </h2>
      {children}
    </section>
  );
}

const TYPE_SCALE = [
  ["display", "text-display", "24 / 32 · 600"],
  ["title", "text-title", "20 / 28 · 600"],
  ["title-sm", "text-title-sm", "16 / 24 · 600"],
  ["body", "text-body", "14 / 22"],
  ["ui", "text-ui", "13 / 20"],
  ["meta", "text-meta", "12 / 16"],
  ["label", "text-label", "11 / 16 · 500 · uppercase"],
  ["mono", "font-mono text-mono", "12 / 18 · Geist Mono"],
] as const;

function TypeScale() {
  return (
    <Section title="Type">
      <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {TYPE_SCALE.map(([name, className, spec]) => (
          <div key={name} className="flex items-baseline gap-4 px-4 py-3">
            <span className="w-20 shrink-0 font-mono text-mono text-muted-foreground">{name}</span>
            <span className={`min-w-0 flex-1 truncate ${className}`}>What should the crew do?</span>
            <span className="shrink-0 text-meta text-muted-foreground">{spec}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

const SURFACES = [
  ["background", "bg-background"],
  ["surface", "bg-surface"],
  ["surface-2", "bg-surface-2"],
  ["raised", "bg-raised"],
  ["accent", "bg-accent"],
  ["border", "bg-border"],
] as const;

const INK = [
  ["foreground", "bg-foreground"],
  ["muted-foreground", "bg-muted-foreground"],
  ["primary", "bg-primary"],
  ["ring", "bg-ring"],
  ["brand", "bg-brand"],
] as const;

const STATUS_TONES = [
  ["success", "bg-success", "bg-success-tint text-success-foreground"],
  ["warning", "bg-warning", "bg-warning-tint text-warning-foreground"],
  ["info", "bg-info", "bg-info-tint text-info-foreground"],
  ["danger", "bg-danger", "bg-danger-tint text-danger-foreground"],
] as const;

function Swatch({ name, className }: { name: string; className: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className={`h-12 rounded-lg border border-border ${className}`} />
      <span className="font-mono text-mono text-muted-foreground">{name}</span>
    </div>
  );
}

function Colours() {
  return (
    <Section
      title="Colour roles"
      hint="Colour is status. Surfaces and ink are neutral; the four status colours appear only for a state the core reported."
    >
      <div className="grid grid-cols-6 gap-3">
        {SURFACES.map(([name, className]) => (
          <Swatch key={name} name={name} className={className} />
        ))}
      </div>
      <div className="grid grid-cols-6 gap-3">
        {INK.map(([name, className]) => (
          <Swatch key={name} name={name} className={className} />
        ))}
      </div>
      <div className="grid grid-cols-4 gap-3">
        {STATUS_TONES.map(([name, fill, tint]) => (
          <div key={name} className="flex flex-col gap-1.5">
            <div className="flex h-12 overflow-hidden rounded-lg border border-border">
              <div className={`w-1/3 ${fill}`} />
              <div className={`flex flex-1 items-center px-3 font-medium text-ui ${tint}`}>
                Text on tint
              </div>
            </div>
            <span className="font-mono text-mono text-muted-foreground">{name}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

function Elevation() {
  return (
    <Section title="Elevation">
      <div className="grid grid-cols-3 gap-4 rounded-lg bg-background p-6">
        <div className="flex h-24 items-end rounded-lg border border-border bg-surface p-3 text-meta text-muted-foreground">
          Level 0 · border
        </div>
        <div className="flex h-24 items-end rounded-xl border border-border bg-popover p-3 text-meta text-muted-foreground shadow-popover">
          Level 1 · popover, menu
        </div>
        <div className="flex h-24 items-end rounded-xl border border-border bg-popover p-3 text-meta text-muted-foreground shadow-dialog">
          Level 2 · dialog, palette
        </div>
      </div>
    </Section>
  );
}

const STATUSES: { status: TaskStatus; attention?: Attention }[] = [
  { status: "todo" },
  { status: "working" },
  { status: "needs_you", attention: { kind: "question", detail: "" } },
  { status: "needs_you", attention: { kind: "gate", detail: "" } },
  { status: "needs_you", attention: { kind: "failed", detail: "" } },
  { status: "needs_you", attention: { kind: "interrupted", detail: "" } },
  { status: "needs_you", attention: { kind: "room_paused", detail: "" } },
  { status: "review" },
  { status: "done" },
];

function Statuses() {
  const now = Date.now();
  return (
    <Section title="Status">
      <div className="grid grid-cols-3 gap-2">
        {STATUSES.map(({ status, attention }) => (
          <div
            key={statusLabel(status, attention)}
            className={`relative flex h-8 items-center gap-3 rounded-md border border-border px-3 ${status === "needs_you" ? needsYouEdge : ""}`}
          >
            <StatusGlyph status={status} attention={attention} withLabel />
            <StatusGlyph status={status} size={14} className="ml-auto" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1 rounded-lg border border-border p-3">
        <div className="flex items-center gap-2">
          <StatusGlyph status="working" />
          <LiveLine text="Editing audit.ts · ran 3 commands" lastEventAt={now} />
        </div>
        <div className="flex items-center gap-2">
          <StatusGlyph status="working" />
          <LiveLine text="Running tests" lastEventAt={now - 5 * 60_000} />
        </div>
        <div>
          <Badge variant="danger">Checks failed</Badge>
        </div>
      </div>
    </Section>
  );
}

function Controls() {
  const [view, setView] = useState<"board" | "floor">("board");
  const [range, setRange] = useState<"7" | "30" | "90">("7");
  return (
    <Section title="Controls">
      <div className="flex flex-wrap items-center gap-2">
        <Button>Start</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="destructive">Delete</Button>
        <Button variant="link">Link</Button>
        <Button disabled>Disabled</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm">
          <Plus />
          Small 28
        </Button>
        <Button>
          <Plus />
          Default 32
        </Button>
        <Button size="lg">Dialog 36</Button>
        <IconButton label="Edit" shortcut="E">
          <Pencil />
        </IconButton>
        <IconButton label="Copy branch" size="icon-sm">
          <Copy />
        </IconButton>
        <IconButton label="Pause room" disabledReason="Nothing is running in this room">
          <Pause />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Badge>Default</Badge>
        <Badge variant="outline">Outline</Badge>
        <Badge variant="success">Passed</Badge>
        <Badge variant="warning">Waiting</Badge>
        <Badge variant="info">Running</Badge>
        <Badge variant="danger">Checks failed</Badge>
        <Kbd>⌘K</Kbd>
        <Kbd>G B</Kbd>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Input placeholder="Task title" aria-label="Task title" />
        <Input placeholder="Invalid" aria-label="Invalid" aria-invalid />
        <Textarea placeholder="Describe the task" aria-label="Describe the task" />
        <div className="flex flex-col gap-3">
          <Select defaultValue="claude-code">
            <SelectTrigger aria-label="Engine" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="claude-code">Claude Code</SelectItem>
              <SelectItem value="codex">Codex</SelectItem>
              <SelectItem value="gemini">Gemini CLI</SelectItem>
            </SelectContent>
          </Select>
          <Input disabled placeholder="Disabled" aria-label="Disabled" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-6 text-ui">
        <span className="flex items-center gap-2">
          <Switch id="pv-switch" defaultChecked />
          <label htmlFor="pv-switch">Work freely</label>
        </span>
        <span className="flex items-center gap-2">
          <Checkbox id="pv-check" defaultChecked />
          <label htmlFor="pv-check">Create agent</label>
        </span>
        <span className="flex items-center gap-2">
          <Checkbox id="pv-check-2" />
          <label htmlFor="pv-check-2">Create flow</label>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Segmented
          size="title"
          label="View"
          value={view}
          onValueChange={setView}
          options={[
            { value: "board", label: "Board" },
            { value: "floor", label: "Floor" },
          ]}
        />
        <Segmented
          label="Range"
          value={range}
          onValueChange={setRange}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
          ]}
        />
      </div>
      <Tabs defaultValue="chat">
        <TabsList>
          <TabsTrigger value="chat">Chat</TabsTrigger>
          <TabsTrigger value="changes">Changes</TabsTrigger>
          <TabsTrigger value="details">Details</TabsTrigger>
        </TabsList>
        <TabsContent value="chat" className="text-muted-foreground">
          The conversation with the agent.
        </TabsContent>
        <TabsContent value="changes" className="text-muted-foreground">
          Files the agent changed.
        </TabsContent>
        <TabsContent value="details">
          <PropertyRow label="Branch">vataha/add-pagination</PropertyRow>
          <PropertyRow label="Agent">
            <AgentAvatar name="Ada" color="red" size="sm" /> Ada
          </PropertyRow>
          <PropertyRow
            label={<Term definition="An installed agent CLI that Vataha drives.">Engine</Term>}
          >
            <EngineGlyph engineId="claude-code" size="sm" /> Claude Code
          </PropertyRow>
        </TabsContent>
      </Tabs>
    </Section>
  );
}

function Layers() {
  return (
    <Section
      title="Layers"
      hint="Escape closes the topmost layer and focus returns to what opened it."
    >
      <div className="flex flex-wrap items-center gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline">Popover</Button>
          </PopoverTrigger>
          <PopoverContent>
            <p className="font-medium">Base branch</p>
            <p className="mt-1 text-muted-foreground">The agent starts from this commit.</p>
          </PopoverContent>
        </Popover>
        <HoverCard>
          <HoverCardTrigger asChild>
            <Button variant="outline">Hover card</Button>
          </HoverCardTrigger>
          <HoverCardContent>
            <PropertyRow label="Started">2 minutes ago</PropertyRow>
            <PropertyRow label="Folder">~/acme-web</PropertyRow>
          </HoverCardContent>
        </HoverCard>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">
              Menu
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLabel>Task</DropdownMenuLabel>
            <DropdownMenuItem>
              <Pencil />
              Rename
              <DropdownMenuShortcut>R</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled>
              <Copy />
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive">
              <Trash2 />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <ContextMenu>
          <ContextMenuTrigger className="flex h-8 items-center rounded-md border border-dashed border-border px-3 text-ui text-muted-foreground">
            Right-click here
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Open</ContextMenuItem>
            <ContextMenuItem>Copy link</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive">Archive</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline">Dialog</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                Delete this task?
                <Hint label="About deleting">The branch and its worktree are removed too.</Hint>
              </DialogTitle>
              <DialogDescription>Its chat and changes cannot be recovered.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="ghost" size="lg">
                  Cancel
                </Button>
              </DialogClose>
              <DialogClose asChild>
                <Button variant="destructive" size="lg">
                  Delete
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline">Sheet</Button>
          </SheetTrigger>
          <SheetContent>
            <SheetHeader>
              <SheetTitle>Edit agent</SheetTitle>
              <SheetDescription>Name, colour, engine and instructions.</SheetDescription>
            </SheetHeader>
            <Input aria-label="Name" defaultValue="Ada" />
          </SheetContent>
        </Sheet>
        <Button
          variant="outline"
          onClick={() =>
            toast("Ada needs an answer", {
              description: "Which date format should the export use?",
              action: { label: "Open", onClick: () => undefined },
            })
          }
        >
          Toast
        </Button>
      </div>
    </Section>
  );
}

const AGENTS: [string, AgentColor][] = [
  ["Ada", "red"],
  ["Bohdan", "orange"],
  ["Chen", "amber"],
  ["Dara", "green"],
  ["Emeka", "teal"],
  ["Freya", "blue"],
  ["Gus", "violet"],
  ["Hana", "pink"],
];

function Identity() {
  return (
    <Section title="Identity">
      <div className="flex flex-col gap-3">
        {(["lg", "md", "sm"] as const).map((size) => (
          <div key={size} className="flex items-center gap-2">
            {AGENTS.map(([name, color]) => (
              <AgentAvatar key={name} name={name} color={color} size={size} />
            ))}
          </div>
        ))}
        <div className="flex items-center gap-2">
          {["claude-code", "codex", "gemini", "antigravity", "grok-build", "my-agent"].map(
            (engine) => (
              <EngineGlyph key={engine} engineId={engine} label={engine} />
            ),
          )}
        </div>
      </div>
    </Section>
  );
}

function States() {
  return (
    <Section title="States">
      <div className="grid grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Empty</CardTitle>
            <CardDescription>A headline, at most one sentence, two ways in.</CardDescription>
          </CardHeader>
          <EmptyState
            className="py-6"
            headline="No tasks yet"
            description="Tasks you start appear here."
            actions={[
              <Button key="new">New task</Button>,
              <Button key="describe" variant="outline">
                Describe it in chat
              </Button>,
            ]}
          />
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Error</CardTitle>
            <CardDescription>
              What happened, one action, the raw message under Details.
            </CardDescription>
          </CardHeader>
          <ErrorState
            className="py-6"
            title="Couldn't load the board"
            description="Vataha did not answer."
            details="ApiError: Can't reach Vataha (status 0)"
            action={<Button variant="outline">Try again</Button>}
          />
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Loading</CardTitle>
          </CardHeader>
          <ListSkeleton rows={5} />
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Skeleton</CardTitle>
          </CardHeader>
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Separator className="my-1" />
            <Skeleton className="h-16 w-full rounded-lg" />
          </div>
        </Card>
      </div>
    </Section>
  );
}
