import type { RoomMessage } from "@shared/contracts";
import { useEffect, useState } from "react";
import { subscribe } from "@/lib/live";

export const MESSAGE_DURATION = 2_000;

/** Only newly reported messages draw lines. Re-entering the Floor never replays history. */
export function useFloorMessages() {
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const stop = subscribe((frame) => {
      if (
        frame.t !== "room.message" ||
        frame.message.sender === "system" ||
        frame.message.mentions.length === 0
      )
        return;
      const message = frame.message;
      setMessages((current) => [...current.filter((entry) => entry.id !== message.id), message]);
      const timer = setTimeout(() => {
        timers.delete(timer);
        setMessages((current) => current.filter((entry) => entry.id !== message.id));
      }, MESSAGE_DURATION);
      timers.add(timer);
    });
    return () => {
      stop();
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  return messages;
}
