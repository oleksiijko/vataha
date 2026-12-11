/** Unseen output is neutral; runtime attention keeps its own glyph and colour. */
export function UnreadMarker({ unread }: { unread: boolean }) {
  if (!unread) return null;
  return (
    <span className="inline-flex shrink-0 items-center" title="New messages">
      <span aria-hidden className="size-1.5 rounded-full bg-primary" />
      <span className="sr-only">New messages</span>
    </span>
  );
}
