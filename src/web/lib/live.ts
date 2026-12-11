import {
  type BusEventFrame,
  type ClientFrame,
  serverFrameSchema,
  WS_UNAUTHORIZED,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { useSyncExternalStore } from "react";
import { getToken } from "./api";

/** "unauthorized" is final: the token is missing or wrong, so reconnecting cannot help. */
export type LiveStatus = "connecting" | "connected" | "reconnecting" | "unauthorized";

type FrameListener = (frame: BusEventFrame, taskId?: string) => void;

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;

const frameListeners = new Set<FrameListener>();
const statusListeners = new Set<() => void>();
/** Watched session ids with how many callers watch each. */
const watched = new Map<string, number>();
const watchedTasks = new Map<string, { watchId: string; listeners: Set<() => void> }>();
const readyTasks = new Set<string>();

let socket: WebSocket | null = null;
let status: LiveStatus = "connecting";
let failures = 0;
let started = false;

function setStatus(next: LiveStatus): void {
  if (status === next) return;
  status = next;
  for (const listener of statusListeners) listener();
}

function send(frame: ClientFrame): void {
  if (socket?.readyState === WebSocket.OPEN && status === "connected") {
    socket.send(JSON.stringify(frame));
  }
}

function connect(): void {
  const token = getToken();
  if (!token) {
    setStatus("unauthorized");
    return;
  }
  const url = new URL("/ws", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url);
  socket = ws;

  ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token } satisfies ClientFrame));
  ws.onmessage = (event) => {
    let data: unknown;
    try {
      data = JSON.parse(String(event.data));
    } catch {
      data = undefined;
    }
    const parsed = serverFrameSchema.safeParse(data);
    if (!parsed.success) {
      console.error("[live] unreadable frame", parsed.error);
      return;
    }
    const frame = parsed.data;
    if (frame.t === "ready") {
      failures = 0;
      setStatus("connected");
      for (const sessionId of watched.keys()) send({ t: "watch", sessionId });
      for (const [taskId, { watchId }] of watchedTasks) send({ t: "watch.task", taskId, watchId });
      return;
    }
    if (frame.t === "task.watched") {
      const watched = watchedTasks.get(frame.taskId);
      if (watched?.watchId !== frame.watchId) return;
      readyTasks.add(frame.taskId);
      for (const ready of watched.listeners) ready();
      return;
    }
    if (frame.t === "error") {
      console.error(`[live] the core refused a frame: ${frame.error}`);
      return;
    }
    for (const listener of frameListeners) {
      try {
        listener(
          frame.t === "task.event" ? frame.event : frame,
          frame.t === "task.event" ? frame.taskId : undefined,
        );
      } catch (error) {
        console.error(`[live] a "${frame.t}" listener failed`, error);
      }
    }
  };
  // A failed connection also fires close, which schedules the retry.
  ws.onclose = (event) => {
    if (socket !== ws) return;
    socket = null;
    readyTasks.clear();
    if (event.code === WS_UNAUTHORIZED) {
      setStatus("unauthorized");
      return;
    }
    setStatus("reconnecting");
    const delay =
      Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** failures) * (0.8 + Math.random() * 0.4);
    failures += 1;
    setTimeout(connect, delay);
  };
}

/** Opens the WebSocket once; later calls do nothing. */
export function startLive(): void {
  if (started) return;
  started = true;
  connect();
}

/** Receives every bus frame: global ones, and those of watched sessions. */
export function subscribe(listener: FrameListener): () => void {
  frameListeners.add(listener);
  return () => frameListeners.delete(listener);
}

/** Receives a session's item and turn frames until the returned function is called. */
export function watch(sessionId: string): () => void {
  const count = watched.get(sessionId) ?? 0;
  watched.set(sessionId, count + 1);
  if (count === 0) send({ t: "watch", sessionId });
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const remaining = (watched.get(sessionId) ?? 1) - 1;
    if (remaining > 0) {
      watched.set(sessionId, remaining);
      return;
    }
    watched.delete(sessionId);
    send({ t: "unwatch", sessionId });
  };
}

export const getLiveStatus = () => status;

export function subscribeLiveStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(subscribeLiveStatus, getLiveStatus);
}

/** Subscribe before reading the task's items; the acknowledgement closes the HTTP/watch gap. */
export function watchTask(taskId: string, onReady: () => void): () => void {
  let watched = watchedTasks.get(taskId);
  if (!watched) {
    watched = { watchId: newId(), listeners: new Set() };
    watchedTasks.set(taskId, watched);
    send({ t: "watch.task", taskId, watchId: watched.watchId });
  }
  watched.listeners.add(onReady);
  if (readyTasks.has(taskId)) onReady();
  return () => {
    if (!watched.listeners.delete(onReady) || watched.listeners.size > 0) return;
    watchedTasks.delete(taskId);
    readyTasks.delete(taskId);
    send({ t: "unwatch.task", taskId });
  };
}
