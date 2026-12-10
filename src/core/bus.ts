import type { BusEventFrame, BusEventName, BusEventPayload } from "@shared/contracts";

type Handler<E extends BusEventName> = (payload: BusEventPayload<E>) => void;
type AnyHandler = (frame: BusEventFrame) => void;

/**
 * The typed in-process event bus. Services emit; `http/ws.ts` forwards every event to
 * clients as a frame (`{ t: event, ...payload }`). Handlers run synchronously in
 * subscription order; one that throws is logged and does not stop the others.
 */
export interface Bus {
  on<E extends BusEventName>(event: E, handler: Handler<E>): () => void;
  onAny(handler: AnyHandler): () => void;
  emit<E extends BusEventName>(event: E, payload: BusEventPayload<E>): void;
}

export function createBus(): Bus {
  const handlers = new Map<BusEventName, Set<(frame: BusEventFrame) => void>>();
  const anyHandlers = new Set<AnyHandler>();

  const run = (handler: AnyHandler, frame: BusEventFrame) => {
    try {
      handler(frame);
    } catch (error) {
      console.error(`[bus] a "${frame.t}" handler failed:`, error);
    }
  };

  return {
    on(event, handler) {
      // Only frames of `event` reach this set, so the frame is that event's payload.
      const wrapped = (frame: BusEventFrame) =>
        handler(frame as unknown as BusEventPayload<typeof event>);
      const set = handlers.get(event) ?? new Set();
      set.add(wrapped);
      handlers.set(event, set);
      return () => set.delete(wrapped);
    },
    onAny(handler) {
      anyHandlers.add(handler);
      return () => anyHandlers.delete(handler);
    },
    emit(event, payload) {
      // TypeScript cannot correlate a generic event with its payload; the signature already does.
      const frame = { t: event, ...payload } as unknown as BusEventFrame;
      for (const handler of [...(handlers.get(event) ?? [])]) run(handler, frame);
      for (const handler of [...anyHandlers]) run(handler, frame);
    },
  };
}
