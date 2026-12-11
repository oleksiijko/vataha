import { Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { IconButton } from "@/ui/icon-button";
import { fieldClass } from "@/ui/input";

export function ReplayControls({
  start,
  end,
  at,
  onTime,
}: {
  start: number;
  end: number;
  at: number;
  onTime: (at: number) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  // Playback starts at the current position; subsequent clock frames do not restart it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: at is captured when playback or speed changes
  useEffect(() => {
    if (!playing) return;
    const began = performance.now();
    const from = at;
    const timer = setInterval(() => {
      const next = Math.min(end, from + (performance.now() - began) * speed);
      onTime(next);
      if (next >= end) setPlaying(false);
    }, 50);
    return () => clearInterval(timer);
  }, [playing, speed, end, onTime]);
  return (
    <fieldset
      className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2"
      aria-label="Replay controls"
    >
      <IconButton
        label={playing ? "Pause replay" : "Play replay"}
        size="icon-sm"
        onClick={() => {
          if (!playing && at >= end) onTime(start);
          setPlaying((current) => !current);
        }}
      >
        {playing ? <Pause /> : <Play />}
      </IconButton>
      <input
        type="range"
        aria-label="Replay time"
        min={start}
        max={Math.max(start + 1, end)}
        step={1}
        value={at}
        className="min-w-12 flex-1 accent-primary"
        onChange={(event) => {
          setPlaying(false);
          onTime(Number(event.target.value));
        }}
      />
      <select
        aria-label="Replay speed"
        className={cn(fieldClass, "h-7 w-14 px-1 text-meta")}
        value={speed}
        onChange={(event) => setSpeed(Number(event.target.value))}
      >
        {[1, 4, 16].map((speed) => (
          <option key={speed} value={speed}>
            {speed}×
          </option>
        ))}
      </select>
      <time
        className="w-full text-center font-mono text-meta text-muted-foreground"
        dateTime={new Date(at).toISOString()}
      >
        {new Date(at).toLocaleTimeString()} · {Math.max(0, (at - start) / 1000).toFixed(1)} s
      </time>
    </fieldset>
  );
}
