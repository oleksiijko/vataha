// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import {
  findActiveAtQuery,
  findAtTokens,
  formatAtToken,
  MAX_REFERENCE_CHECKS,
  MAX_REFERENCE_FILES,
} from "@shared/at-refs";
import type { Task } from "@shared/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Truncated } from "@/ui/layout";
import { Popover, PopoverAnchor, PopoverContent } from "@/ui/popover";
import { useAutoGrow } from "@/ui/textarea";

const FIELD =
  "max-h-[calc(8lh+1rem)] min-h-[calc(1lh+1rem)] w-full px-3 py-2 text-body whitespace-pre-wrap break-words";

export function ReferenceField({
  task,
  value,
  onChange,
  label = "Message",
  placeholder,
  className,
  describedBy,
  inputRef,
  onSubmit,
  disabled = false,
  onFiles,
}: {
  task: Task;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  className?: string;
  describedBy?: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onSubmit?: () => void;
  disabled?: boolean;
  onFiles?: (files: File[]) => void;
}) {
  const localRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? localRef;
  const mirror = useRef<HTMLDivElement>(null);
  const id = useId();
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [checkedValue, setCheckedValue] = useState(value);
  const files = useQuery({
    queryKey: ["reference-files", task.id, task.worktreePath, task.status],
    queryFn: ({ signal }) => api.tasks.referenceFiles(task.id, signal),
    enabled: focused,
  });
  useEffect(() => {
    const timer = setTimeout(() => setCheckedValue(value), 250);
    return () => clearTimeout(timer);
  }, [value]);
  const paths = useMemo(
    () =>
      [...new Set(findAtTokens(checkedValue).map((token) => token.path))].slice(
        0,
        MAX_REFERENCE_CHECKS,
      ),
    [checkedValue],
  );
  const checked = useQuery({
    queryKey: ["reference-check", task.id, task.worktreePath, task.status, paths],
    queryFn: ({ signal }) => api.tasks.checkReferences(task.id, paths, signal),
    enabled: paths.length > 0,
  });
  const valid = new Set(checked.data?.valid ?? []);
  const commands = useQuery({
    queryKey: ["commands", task.id],
    queryFn: ({ signal }) => api.composer.commands(task.id, signal),
    enabled: focused,
    refetchInterval: focused ? 5000 : false,
  });
  const slash = /(?:^|\s)\/([^\s/]*)$/.exec(value.slice(0, caret));
  const slashQuery = slash
    ? {
        start: caret - (slash[1]?.length ?? 0) - 1,
        end: caret,
        query: slash[1] ?? "",
        quoted: false,
      }
    : null;
  const query = findActiveAtQuery(value, caret) ?? slashQuery;
  const isSlash = slashQuery !== null;
  const slice = query ? value.slice(query.start, query.end) : "";
  const queryText = query?.query;
  const rows = useMemo(() => {
    if (queryText === undefined) return [];
    const prefix = queryText.toLowerCase();
    return (
      isSlash ? (commands.data ?? []).map((command) => command.name) : (files.data?.paths ?? [])
    )
      .filter((path) => path.toLowerCase().startsWith(prefix))
      .slice(0, 30);
  }, [files.data, commands.data, isSlash, queryText]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: changed suggestions reset the highlighted option
  useEffect(() => setActive(0), [rows]);
  useEffect(() => {
    document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [id, active]);
  const open = focused && query !== null && dismissed !== slice && rows.length > 0;
  useAutoGrow(ref, value);
  useEffect(() => {
    const textarea = ref.current;
    const backdrop = mirror.current;
    if (!textarea || !backdrop) return;
    const sync = () => {
      backdrop.style.width = `${textarea.clientWidth}px`;
      backdrop.scrollTop = textarea.scrollTop;
    };
    const observer = new ResizeObserver(sync);
    observer.observe(textarea);
    sync();
    return () => observer.disconnect();
  }, [ref]);
  function choose(path: string, descend: boolean) {
    if (!query) return;
    const insertion = isSlash
      ? `/${path} `
      : descend && path.endsWith("/")
        ? `@${query.quoted || /\s/.test(path) ? '"' : ""}${path}`
        : `${formatAtToken(path)} `;
    const next = value.slice(0, query.start) + insertion + value.slice(query.end);
    const position = query.start + insertion.length;
    onChange(next);
    setCaret(position);
    setDismissed(null);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(position, position);
    });
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive(
          (index) => (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length,
        );
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        const path = rows[active];
        if (path) {
          event.preventDefault();
          choose(path, event.key === "Tab");
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(slice);
        return;
      }
    }
    if (event.key === "Escape") event.currentTarget.blur();
    if (event.key === "Enter" && !event.shiftKey && onSubmit) {
      event.preventDefault();
      onSubmit();
    }
  }
  const tokens = findAtTokens(value);
  let previous = 0;
  return (
    <div className="relative min-w-0">
      <Popover open={open}>
        <PopoverContent
          side="top"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          id={`${id}-list`}
          role="listbox"
          aria-label={isSlash ? "Commands" : "Files and folders"}
          className="max-h-[min(14rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) overflow-auto p-1"
        >
          {rows.map((path, index) => (
            <button
              key={path}
              id={`${id}-${index}`}
              type="button"
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(path, false)}
              className={cn(
                "block min-h-8 w-full truncate rounded px-2 text-left font-mono text-mono hover:bg-accent",
                index === active && "bg-accent",
              )}
            >
              <Truncated>{path}</Truncated>
            </button>
          ))}
        </PopoverContent>
        <PopoverAnchor asChild>
          <div className="relative">
            <div
              ref={mirror}
              aria-hidden
              className={cn(
                FIELD,
                "pointer-events-none absolute inset-0 overflow-hidden text-transparent",
              )}
            >
              {tokens.map((token) => {
                const before = value.slice(previous, token.start);
                previous = token.end;
                return (
                  <span key={token.start}>
                    {before}
                    <mark
                      className={cn(
                        "rounded-sm bg-transparent text-transparent",
                        valid.has(token.path) && "bg-info-tint underline decoration-info/50",
                      )}
                    >
                      {token.raw}
                    </mark>
                  </span>
                );
              })}
              {value.slice(previous)}
              {"\n"}
            </div>
            <textarea
              ref={ref}
              aria-label={label}
              aria-describedby={describedBy}
              role="combobox"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={open}
              aria-controls={open ? `${id}-list` : undefined}
              aria-activedescendant={open ? `${id}-${active}` : undefined}
              value={value}
              disabled={disabled}
              rows={1}
              placeholder={placeholder}
              onChange={(event) => {
                onChange(event.target.value);
                setCaret(event.target.selectionStart);
                setDismissed(null);
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onFocus={() => {
                setFocused(true);
                void files.refetch();
                void checked.refetch();
              }}
              onBlur={() => setFocused(false)}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData.files);
                if (files.length && onFiles) {
                  event.preventDefault();
                  onFiles(files);
                }
              }}
              onDragOver={(event) => {
                if (onFiles && event.dataTransfer.types.includes("Files")) event.preventDefault();
              }}
              onDrop={(event) => {
                if (onFiles && event.dataTransfer.files.length) {
                  event.preventDefault();
                  onFiles(Array.from(event.dataTransfer.files));
                }
              }}
              onKeyDown={keyDown}
              onScroll={(event) => {
                if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop;
              }}
              className={cn(
                FIELD,
                "relative block resize-none bg-transparent outline-none placeholder:text-muted-foreground rounded-md",
                "focus-visible:ring-2 focus-visible:ring-ring",
                className,
              )}
            />
          </div>
        </PopoverAnchor>
      </Popover>
      {focused && query && (isSlash ? commands.isLoading : files.isLoading) && (
        <p role="status" className="px-3 text-meta text-muted-foreground">
          Reading suggestions…
        </p>
      )}
      {focused && query && (isSlash ? commands.error : files.error) && (
        <div role="status" className="px-3 text-meta text-muted-foreground">
          {describeFailure(isSlash ? commands.error : files.error).message}{" "}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void (isSlash ? commands.refetch() : files.refetch());
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {focused && query && (isSlash ? commands.data : files.data) && rows.length === 0 && (
        <p role="status" className="px-3 text-meta text-muted-foreground">
          {isSlash ? "No matching commands reported." : "No matching files."}
        </p>
      )}
      {focused && query && !isSlash && files.data?.truncated && (
        <p className="px-3 text-meta text-muted-foreground">
          Showing the first {MAX_REFERENCE_FILES.toLocaleString()} files.
        </p>
      )}
      {checkedValue === value &&
        !checked.isFetching &&
        !checked.error &&
        checked.data &&
        checked.data.unresolved.length > 0 && (
          <p role="status" className="px-3 pb-1 text-meta text-muted-foreground">
            {checked.data.unresolved.length} unresolved{" "}
            {checked.data.unresolved.length === 1 ? "reference" : "references"} — sent as typed.
          </p>
        )}
    </div>
  );
}
