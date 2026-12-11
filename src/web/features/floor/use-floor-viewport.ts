import { useCallback, useEffect, useRef, useState } from "react";
import { insideLayer, isTyping } from "@/app/shortcuts";
import type { Point } from "./floor-model";

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 3;
const ZOOM_STEP = 1.2;

/** Native scrolling keeps every desk reachable, including through keyboard focus. */
export function useFloorViewport(width: number, height: number) {
  const viewport = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const pointers = useRef(new Map<number, Point & { canPan: boolean }>());
  const pinched = useRef(false);
  const pendingScroll = useRef<Point | null>(null);

  const zoomAt = useCallback(
    (value: number, point?: Point) => {
      const el = viewport.current;
      if (!el) return;
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
      const anchor = point ?? { x: el.clientWidth / 2, y: el.clientHeight / 2 };
      const ratio = next / zoomRef.current;
      const left = Math.max(0, (el.clientWidth - width * zoomRef.current) / 2);
      const top = Math.max(0, (el.clientHeight - height * zoomRef.current) / 2);
      pendingScroll.current = {
        x:
          (el.scrollLeft + anchor.x - left) * ratio +
          Math.max(0, (el.clientWidth - width * next) / 2) -
          anchor.x,
        y:
          (el.scrollTop + anchor.y - top) * ratio +
          Math.max(0, (el.clientHeight - height * next) / 2) -
          anchor.y,
      };
      zoomRef.current = next;
      setZoom(next);
    },
    [width, height],
  );

  const fit = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    const next = Math.max(MIN_ZOOM, Math.min(1, el.clientWidth / width, el.clientHeight / height));
    zoomRef.current = next;
    pendingScroll.current = { x: 0, y: 0 };
    setZoom(next);
    el.scrollTo(0, 0);
  }, [width, height]);

  // Zoom must commit its new scroll extent before restoring the point under the pointer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: zoom is the DOM size commit, read through the ref below.
  useEffect(() => {
    const el = viewport.current;
    const scroll = pendingScroll.current;
    if (el && scroll) el.scrollTo(scroll.x, scroll.y);
    pendingScroll.current = null;
  }, [zoom]);

  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    fit();
    return () => observer.disconnect();
  }, [fit]);

  const zoomIn = useCallback(() => zoomAt(zoomRef.current * ZOOM_STEP), [zoomAt]);
  const zoomOut = useCallback(() => zoomAt(zoomRef.current / ZOOM_STEP), [zoomAt]);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const box = el.getBoundingClientRect();
      zoomAt(zoomRef.current * Math.exp(-event.deltaY * 0.01), {
        x: event.clientX - box.left,
        y: event.clientY - box.top,
      });
    };
    const key = (event: KeyboardEvent) => {
      if (isTyping(event.target) || insideLayer(event.target) || event.altKey) return;
      if (!event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        fit();
      } else if ((event.metaKey || event.ctrlKey) && ["+", "=", "-"].includes(event.key)) {
        event.preventDefault();
        if (event.key === "-") zoomOut();
        else zoomIn();
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("keydown", key);
    return () => {
      el.removeEventListener("wheel", wheel);
      window.removeEventListener("keydown", key);
    };
  }, [fit, zoomIn, zoomOut, zoomAt]);

  return {
    viewport,
    zoom,
    fit,
    zoomIn,
    zoomOut,
    pan: {
      onPointerDownCapture(event: React.PointerEvent<HTMLElement>) {
        if (
          event.button !== 0 ||
          !(event.target instanceof Element) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        const canPan = !event.target.closest("a,button,input,select,textarea");
        if (event.pointerType !== "touch" && !canPan) return;
        if (pointers.current.size === 0) pinched.current = false;
        pointers.current.set(event.pointerId, {
          x: event.clientX,
          y: event.clientY,
          canPan,
        });
        if (pointers.current.size > 1) {
          pinched.current = true;
          // The second contact takes ownership from a desk's drag handler.
          for (const id of pointers.current.keys()) event.currentTarget.setPointerCapture(id);
          event.preventDefault();
          event.stopPropagation();
        } else if (canPan) event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMoveCapture(event: React.PointerEvent<HTMLElement>) {
        const previous = pointers.current.get(event.pointerId);
        if (!previous) return;
        const next = { x: event.clientX, y: event.clientY, canPan: previous.canPan };
        const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
        if (other) {
          const before = Math.hypot(previous.x - other.x, previous.y - other.y);
          const after = Math.hypot(next.x - other.x, next.y - other.y);
          if (before > 0) {
            const box = event.currentTarget.getBoundingClientRect();
            zoomAt((zoomRef.current * after) / before, {
              x: (next.x + other.x) / 2 - box.left,
              y: (next.y + other.y) / 2 - box.top,
            });
          }
        } else if (previous.canPan && !pinched.current) {
          event.currentTarget.scrollLeft -= next.x - previous.x;
          event.currentTarget.scrollTop -= next.y - previous.y;
        }
        pointers.current.set(event.pointerId, next);
        if (pinched.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onPointerUpCapture(event: React.PointerEvent<HTMLElement>) {
        pointers.current.delete(event.pointerId);
        if (pinched.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onPointerCancelCapture(event: React.PointerEvent<HTMLElement>) {
        pointers.current.delete(event.pointerId);
        if (pinched.current) event.stopPropagation();
      },
      onLostPointerCapture(event: React.PointerEvent<HTMLElement>) {
        if (event.target === event.currentTarget) pointers.current.delete(event.pointerId);
      },
      onClickCapture(event: React.MouseEvent<HTMLElement>) {
        // Keep suppressing the gesture's synthetic click until the next pointer down.
        // Keyboard activation has detail 0 and remains available.
        if (pinched.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
    },
  };
}
