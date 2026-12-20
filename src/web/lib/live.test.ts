import { expect, test } from "bun:test";
import { newId } from "@shared/ids";
import { initToken } from "./api";
import { startLive, subscribe, watchTask } from "./live";

test("task watches share a subscription, reject stale acknowledgements and release the last listener", () => {
  const originals = new Map(
    ["window", "history", "sessionStorage", "WebSocket"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const sent: { t: string; taskId?: string; watchId?: string }[] = [];
  let socket: Socket | undefined;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    constructor() {
      socket = this;
    }
    send(text: string) {
      sent.push(JSON.parse(text));
    }
    receive(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
  }
  const set = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, value });
  set("window", {
    location: {
      href: "http://127.0.0.1:4898/",
      hash: `#token=${"1".repeat(64)}`,
      pathname: "/",
      search: "",
    },
  });
  set("history", { replaceState: () => undefined });
  set("sessionStorage", { removeItem: () => undefined });
  set("WebSocket", Socket);
  const stops: (() => void)[] = [];
  try {
    initToken();
    startLive();
    if (!socket) throw new Error("Live did not connect");
    socket.onopen?.();
    socket.receive({ t: "ready" });
    const taskId = newId();
    let first = 0;
    let second = 0;
    const stopFirst = watchTask(taskId, () => first++);
    stops.push(stopFirst);
    const firstWatch = sent.at(-1);
    const stopSecond = watchTask(taskId, () => second++);
    stops.push(stopSecond);
    expect(sent.filter((frame) => frame.t === "watch.task")).toHaveLength(1);
    expect(first + second).toBe(0);
    socket.receive({ t: "task.watched", taskId, watchId: firstWatch?.watchId });
    expect([first, second]).toEqual([1, 1]);
    stopFirst();
    expect(sent.at(-1)?.t).toBe("watch.task");
    stopSecond();
    expect(sent.at(-1)?.t).toBe("unwatch.task");
    stops.push(watchTask(taskId, () => first++));
    const nextWatch = sent.at(-1);
    socket.receive({ t: "task.watched", taskId, watchId: firstWatch?.watchId });
    expect(first).toBe(1);
    socket.receive({ t: "task.watched", taskId, watchId: nextWatch?.watchId });
    expect(first).toBe(2);
    const received: string[] = [];
    stops.push(
      subscribe((frame, owner) => {
        if (frame.t === "item.delta") received.push(`${owner}:${frame.delta}`);
      }),
    );
    socket.receive({
      t: "task.event",
      taskId,
      event: { t: "item.delta", sessionId: newId(), itemId: newId(), delta: "hello" },
    });
    expect(received).toEqual([`${taskId}:hello`]);
  } finally {
    for (const stop of stops) stop();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
