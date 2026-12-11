import type { Task } from "@shared/contracts";
import { ArrowDownIcon } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { LiveLine } from "@/ui/status";
import { BlockView, ChatOffers, ReadOnlyChat, SearchTarget } from "./blocks";
import { distanceFromBottom, INITIAL_PIN, pinReducer } from "./pin";
import { type Block, noticeOffers } from "./transcript";

/** How close to the top the next older page starts loading. */
const OLDER_MARGIN_PX = 600;

export type ConversationHandle = {
  /** Scrolls to the newest content and follows it again. */
  jumpToLatest: () => void;
};

type ConversationProps = {
  handle: RefObject<ConversationHandle | null>;
  task: Task;
  blocks: Block[];
  /** When anything last happened, for "quiet for 2m". */
  lastEventAt: number;
  hasMore: boolean;
  loadOlder?: () => Promise<void>;
  searchTarget?: string;
  onLatest?: () => void;
  loadingOlder: boolean;
  olderError: unknown;
  /** Above the messages: the empty state, a failed start. */
  header?: ReactNode;
};

/**
 * The chat column. It follows new content only while the user is at the bottom; scrolled
 * up, a "Jump to latest" pill appears instead. Older items load in pages as the user
 * scrolls up, keeping the view where it was.
 */
export function Conversation({
  handle,
  task,
  blocks,
  lastEventAt,
  hasMore,
  loadOlder,
  loadingOlder,
  olderError,
  header,
  searchTarget,
  onLatest,
}: ConversationProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const [pin, dispatch] = useReducer(pinReducer, INITIAL_PIN);
  const stuck = useRef(pin.stuck);
  stuck.current = pin.stuck;
  /**
   * Where the view was when an older page was asked for: a block to keep in place, and the
   * scroll height as a fallback for when that block is merged away (a work group that
   * continues across the page boundary).
   */
  const restore = useRef<{ node: HTMLElement | null; offset: number; height: number } | null>(null);
  const offer = noticeOffers(task);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the two flags are the identity
  const offers = useMemo(() => offer, [offer.continue, offer.send]);

  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useImperativeHandle(
    handle,
    () => ({
      jumpToLatest: () => {
        dispatch({ type: "jumped" });
        stuck.current = true;
        toBottom();
      },
    }),
    [toBottom],
  );

  const requestOlder = useCallback(() => {
    const el = scrollRef.current;
    // One page at a time: the next waits until this one is on screen.
    if (!el || !hasMore || !loadOlder || loadingOlder || restore.current) return;
    const node = contentRef.current?.querySelector<HTMLElement>("[data-block]") ?? null;
    restore.current = { node, offset: node?.offsetTop ?? 0, height: el.scrollHeight };
    void loadOlder();
  }, [hasMore, loadOlder, loadingOlder]);
  const requestOlderRef = useRef(requestOlder);
  requestOlderRef.current = requestOlder;

  // After every change: keep the view put on a prepend, follow new content when stuck,
  // otherwise note that something arrived below.
  const firstKey = blocks[0]?.key;
  const lastBlock = blocks.at(-1);
  const lastKey = lastBlock ? `${lastBlock.key}:${signature(lastBlock)}` : "";
  const previous = useRef({ firstKey, lastKey });
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = previous.current;
    previous.current = { firstKey, lastKey };
    if (!el || searchTarget) return;
    if (restore.current && firstKey !== before.firstKey) {
      // Relative to where the user is now: they may have scrolled while the page loaded.
      const { node, offset, height } = restore.current;
      restore.current = null;
      el.scrollTop +=
        node?.isConnected === true ? node.offsetTop - offset : el.scrollHeight - height;
      // A short page leaves the top in reach; the observer will not fire again for it.
      if (el.scrollTop < OLDER_MARGIN_PX) requestOlderRef.current();
      return;
    }
    if (stuck.current) {
      toBottom();
      return;
    }
    if (lastKey !== before.lastKey) dispatch({ type: "appended" });
  }, [firstKey, lastKey, toBottom, searchTarget]);

  useLayoutEffect(() => {
    if (!searchTarget) return;
    stuck.current = false;
    const target =
      contentRef.current?.querySelector<HTMLElement>('[data-search-match="true"]') ??
      contentRef.current?.querySelector<HTMLElement>('[data-search-target="true"]');
    const scroller = scrollRef.current;
    if (target && scroller) {
      // scrollIntoView also moves the outer shell and can hide the task header on phones.
      const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset - Math.max(0, (scroller.clientHeight - target.clientHeight) / 2);
    }
  }, [searchTarget]);

  // Content that grows after the render (a row opening, fonts, wrapping) keeps the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const observer = new ResizeObserver(() => {
      if (stuck.current && !searchTarget) toBottom();
    });
    observer.observe(el);
    observer.observe(content);
    return () => observer.disconnect();
  }, [toBottom, searchTarget]);

  // Nothing will be prepended after a failure: forget the saved position.
  useEffect(() => {
    if (olderError) restore.current = null;
  }, [olderError]);

  // Scrolling near the top loads the page before.
  useEffect(() => {
    const el = scrollRef.current;
    const top = topRef.current;
    if (!el || !top || !hasMore || olderError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) requestOlder();
      },
      { root: el, rootMargin: `${OLDER_MARGIN_PX}px 0px 0px 0px` },
    );
    observer.observe(top);
    return () => observer.disconnect();
  }, [hasMore, olderError, requestOlder]);

  const working = task.status === "working";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <section
        ref={scrollRef}
        onScroll={(event) =>
          !searchTarget &&
          dispatch({ type: "scrolled", distance: distanceFromBottom(event.currentTarget) })
        }
        // Agent text can hold words longer than the column; they break rather than scroll.
        className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] [overflow-wrap:anywhere]"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the log scrolls by keyboard
        tabIndex={0}
        aria-label="Conversation"
        aria-busy={loadingOlder || undefined}
      >
        <div
          ref={contentRef}
          className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-4 py-6 md:px-6"
        >
          <div ref={topRef} />
          {hasMore && (
            <div className="flex flex-col items-center gap-1">
              {olderError ? (
                <p className="text-meta text-danger-foreground">
                  Could not load earlier messages: {describeFailure(olderError).message}
                </p>
              ) : null}
              <Button variant="ghost" size="sm" disabled={loadingOlder} onClick={requestOlder}>
                {loadingOlder
                  ? "Loading earlier messages…"
                  : olderError
                    ? "Try again"
                    : "Load earlier messages"}
              </Button>
            </div>
          )}
          {header}
          <ReadOnlyChat value={task.archivedAt !== null}>
            <ChatOffers value={offers}>
              {blocks.map((block) => {
                const matched =
                  searchTarget &&
                  (block.kind === "work"
                    ? block.entries.some(
                        (entry) =>
                          entry.item.id === searchTarget ||
                          (entry.kind === "tool" && entry.permission?.id === searchTarget),
                      )
                    : "item" in block && block.item.id === searchTarget);
                return (
                  <div
                    key={block.key}
                    data-block={block.kind}
                    data-search-target={!!matched}
                    className={
                      matched ? "rounded-md outline-2 outline-offset-4 outline-ring" : undefined
                    }
                  >
                    <SearchTarget value={matched ? searchTarget : null}>
                      <BlockView block={block} />
                    </SearchTarget>
                  </div>
                );
              })}
            </ChatOffers>
          </ReadOnlyChat>
          {working && !searchTarget && (
            <div className="flex h-6 items-center gap-2" data-testid="live-line">
              <span
                aria-hidden
                className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-info"
              />
              <LiveLine text={task.activity} lastEventAt={lastEventAt} />
            </div>
          )}
        </div>
      </section>
      {(!pin.stuck || searchTarget) && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            variant="outline"
            size="sm"
            className="pointer-events-auto rounded-full shadow-popover"
            onClick={() => {
              if (onLatest) {
                onLatest();
                return;
              }
              dispatch({ type: "jumped" });
              stuck.current = true;
              toBottom();
            }}
          >
            <ArrowDownIcon />
            {searchTarget ? "Back to latest" : pin.unseen ? "New messages" : "Jump to latest"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** What changes when the last block grows: text length, status, entry count. */
function signature(block: Block): string {
  switch (block.kind) {
    case "work": {
      const last = block.entries.at(-1);
      return `${block.entries.length}:${last?.item.updatedAt ?? 0}`;
    }
    case "text":
      return `${block.item.text.length}`;
    default:
      return "item" in block ? `${block.item.updatedAt}` : "";
  }
}

/** The first-load placeholder: a few message shapes. */
