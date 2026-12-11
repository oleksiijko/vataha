import type { Task } from "@shared/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { ErrorState } from "@/ui/states";
import { Conversation, type ConversationHandle } from "./Conversation";
import { ConversationSkeleton } from "./skeletons";
import { buildBlocks, noticeOffers } from "./transcript";

export function HistorySearch({
  task,
  inputRef,
  onClose,
  children,
}: {
  task: Task;
  inputRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const latestText = useRef(text);
  latestText.current = text.trim();
  useEffect(() => {
    inputRef.current?.focus();
  }, [inputRef]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(text.trim());
      setIndex(0);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [text]);
  const results = useInfiniteQuery({
    queryKey: ["task-search", task.id, query],
    staleTime: 0,
    enabled: query.length > 0,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => api.tasks.search(task.id, query, pageParam, signal),
    getNextPageParam: (page) => page.nextBefore ?? undefined,
  });
  const matches = results.data?.pages.flatMap((page) => page.matches) ?? [];
  const match = matches[index];
  const context = useQuery({
    queryKey: ["task-search-context", task.id, match?.itemId],
    staleTime: 0,
    enabled: !!match,
    queryFn: ({ signal }) => {
      if (!match) throw new Error("Choose a search result first.");
      return api.tasks.context(task.id, match.itemId, signal);
    },
  });
  const blocks = useMemo(
    () => buildBlocks(context.data?.items ?? [], task, null),
    [context.data, task],
  );
  const handle = useRef<ConversationHandle>(null);
  const pending = text.trim() !== query || results.isFetching;
  const next = () => {
    if (pending) return;
    if (index + 1 < matches.length) setIndex(index + 1);
    else if (results.hasNextPage) {
      // Query owns the failure and retry UI. Keep the current result on a failed page.
      void results.fetchNextPage().then((page) => {
        if (
          latestText.current === query &&
          !page.isError &&
          (page.data?.pages.flatMap((p) => p.matches).length ?? 0) > index + 1
        )
          setIndex(index + 1);
      });
    }
  };
  let resultStatus: ReactNode = "Search the whole conversation";
  if (pending && query) resultStatus = "Searching…";
  else if (results.error)
    resultStatus = (
      <span className="text-danger-foreground">
        Could not search: {describeFailure(results.error).message}{" "}
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void (results.isFetchNextPageError ? results.fetchNextPage() : results.refetch())
          }
        >
          Try again
        </Button>
      </span>
    );
  else if (query)
    resultStatus =
      matches.length === 0
        ? "No matching messages"
        : `${index + 1} of ${matches.length}${results.hasNextPage ? "+" : ""} messages`;

  let body = children;
  if (match && query === text.trim()) {
    body = context.isPending ? (
      <ConversationSkeleton />
    ) : context.error ? (
      <ErrorState
        title="Could not load this message"
        description={describeFailure(context.error).message}
        action={
          <Button variant="outline" onClick={() => void context.refetch()}>
            Try again
          </Button>
        }
      />
    ) : (
      <Conversation
        key={match.itemId}
        handle={handle}
        working={task.status === "working"}
        activity={task.activity}
        offers={noticeOffers(task)}
        readOnly={task.archivedAt !== null}
        blocks={blocks}
        lastEventAt={task.activityAt}
        hasMore={false}
        loadingOlder={false}
        olderError={null}
        searchTarget={match.itemId}
        onLatest={onClose}
        header={
          <p className="text-center text-meta text-muted-foreground">Messages around this result</p>
        }
      />
    );
  }
  return (
    <>
      <search
        aria-label="Find in conversation"
        className="flex flex-col gap-1 border-b border-border px-3 py-2"
      >
        <div className="flex min-w-0 items-center gap-1">
          <Input
            ref={inputRef}
            aria-label="Find in conversation"
            type="search"
            placeholder="Search all messages"
            maxLength={256}
            value={text}
            className="min-w-0 flex-1"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              }
              if (event.key === "Enter") {
                event.preventDefault();
                if (event.shiftKey) setIndex((value) => Math.max(0, value - 1));
                else next();
              }
            }}
          />
          <IconButton
            label="Previous result"
            disabledReason={index === 0 || pending ? "No previous result" : undefined}
            onClick={() => setIndex((value) => Math.max(0, value - 1))}
          >
            <ArrowUp />
          </IconButton>
          <IconButton
            label="Next result"
            disabledReason={
              pending || (!results.hasNextPage && index + 1 >= matches.length)
                ? "No next result"
                : undefined
            }
            onClick={next}
          >
            <ArrowDown />
          </IconButton>
          <IconButton label="Close search" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        <div role="status" className="min-h-5 text-meta text-muted-foreground">
          {resultStatus}
        </div>
        {match && !pending && (
          <p className="line-clamp-2 break-words text-meta" data-testid="search-snippet">
            {match.snippet}
          </p>
        )}
      </search>
      {body}
    </>
  );
}
