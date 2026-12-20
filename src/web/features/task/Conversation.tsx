import type { LaunchSnapshot } from "@shared/contracts";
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
  useState,
} from "react";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { LiveLine } from "@/ui/status";
import { BlockPage, ChatOffers, MessageActions, quotedMessage, ReadOnlyChat } from "./blocks";
import { distanceFromBottom, INITIAL_PIN, pinReducer } from "./pin";
import { TaskFilesContext } from "./TaskFiles";
import { type Block, blockPages, type NoticeOffers } from "./transcript";

/** How close to the top the next older page starts loading. */
const OLDER_MARGIN_PX = 600;

export type ConversationHandle = {
  /** Scrolls to the newest content and follows it again. */
  jumpToLatest: () => void;
  /** Opens a named consent card without following later messages. */
  focusItem: (elementId: string) => boolean;
};

type ConversationProps = {
  handle: RefObject<ConversationHandle | null>;
  working: boolean;
  activity?: string | null;
  readOnly?: boolean;
  offers: NoticeOffers;
  blocks: Block[];
  /** When anything last happened, for "quiet for 2m". */
  lastEventAt: number;
  hasMore?: boolean;
  loadOlder?: () => Promise<void>;
  loadingOlder?: boolean;
  olderError?: unknown;
  searchTarget?: string;
  onLatest?: () => void;
  /** Above the messages: the empty state, a failed start. */
  header?: ReactNode;
  onInsert?: (text: string) => void;
  launch?: LaunchSnapshot | null;
  assistant?: string;
  taskId?: string;
};

/**
 * The chat column. It follows new content only while the user is at the bottom; scrolled
 * up, a "Jump to latest" pill appears instead. Older items load in pages as the user
 * scrolls up, keeping the view where it was.
 */
export function Conversation({
  handle,
  working,
  activity = null,
  readOnly = false,
  offers,
  blocks,
  lastEventAt,
  hasMore,
  loadOlder,
  loadingOlder,
  olderError,
  header,
  searchTarget,
  onLatest,
  onInsert,
  launch,
  assistant,
  taskId,
}: ConversationProps) {
  const [selection, setSelection] = useState("");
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
      focusItem: (elementId) => {
        const target = document.getElementById(elementId);
        const viewport = scrollRef.current;
        if (!target || !viewport?.contains(target)) return false;
        stuck.current = false;
        target.scrollIntoView({ block: "center" });
        dispatch({ type: "scrolled", distance: distanceFromBottom(viewport) });
        target.focus({ preventScroll: true });
        return true;
      },
    }),
    [toBottom],
  );

  const requestOlder = useCallback(() => {
    const el = scrollRef.current;
    // One page at a time: the next waits until this one is on screen.
    if (!el || !hasMore || !loadOlder || loadingOlder || restore.current) return;
    const node = contentRef.current?.querySelector<HTMLElement>("[data-block]") ?? null;
    restore.current = {
      node,
      // Layout containment gives each page its own offset parent. Use scroll coordinates.
      offset: node ? node.getBoundingClientRect().top + el.scrollTop : 0,
      height: el.scrollHeight,
    };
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
        node?.isConnected === true
          ? node.getBoundingClientRect().top + el.scrollTop - offset
          : el.scrollHeight - height;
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

  const actions = useMemo(
    () => ({ insert: readOnly ? undefined : onInsert, launch, assistant }),
    [onInsert, launch, assistant, readOnly],
  );
  const pages = useMemo(() => blockPages(blocks), [blocks]);

  function rememberSelection() {
    const selected = window.getSelection();
    const content = contentRef.current;
    if (!selected?.rangeCount || !content) {
      setSelection("");
      return;
    }
    const range = selected.getRangeAt(0).cloneRange();
    if (!range.intersectsNode(content)) {
      setSelection("");
      return;
    }
    // Selecting a whole paragraph can put the end in the composer in Chromium/WebKit.
    // Quote only the part of the native selection inside the conversation.
    if (!content.contains(range.startContainer)) range.setStart(content, 0);
    if (!content.contains(range.endContainer)) range.setEnd(content, content.childNodes.length);
    setSelection(range.toString().trimEnd());
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <section
        ref={scrollRef}
        onMouseUp={rememberSelection}
        onKeyUp={rememberSelection}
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
          <TaskFilesContext value={taskId ?? null}>
            <ReadOnlyChat value={readOnly}>
              <MessageActions value={actions}>
                <ChatOffers value={offers}>
                  {[...pages].map(([key, page]) => (
                    <BlockPage key={key} blocks={page} searchTarget={searchTarget} />
                  ))}
                </ChatOffers>
              </MessageActions>
            </ReadOnlyChat>
          </TaskFilesContext>
          {working && !readOnly && !searchTarget && (
            <div className="flex h-6 items-center gap-2" data-testid="live-line">
              <span
                aria-hidden
                className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-info"
              />
              <LiveLine text={activity} lastEventAt={lastEventAt} />
            </div>
          )}
        </div>
      </section>
      {selection.trim() && onInsert && !readOnly && (
        <div className="absolute right-4 bottom-12">
          <Button
            size="sm"
            variant="outline"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onInsert(quotedMessage(selection));
              setSelection("");
            }}
          >
            Quote selection
          </Button>
        </div>
      )}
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
