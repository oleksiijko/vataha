import type { AgentColor } from "@shared/contracts";
import {
  Asterisk,
  FlaskConical,
  Hexagon,
  type LucideIcon,
  Orbit,
  Slash,
  Sparkle,
  SquareTerminal,
} from "lucide-react";
import { cn } from "@/lib/utils";

const HUE: Record<AgentColor, string> = {
  red: "bg-agent-red-tint text-agent-red",
  orange: "bg-agent-orange-tint text-agent-orange",
  amber: "bg-agent-amber-tint text-agent-amber",
  green: "bg-agent-green-tint text-agent-green",
  teal: "bg-agent-teal-tint text-agent-teal",
  blue: "bg-agent-blue-tint text-agent-blue",
  violet: "bg-agent-violet-tint text-agent-violet",
  pink: "bg-agent-pink-tint text-agent-pink",
};

const TILE_SIZE = {
  sm: "size-5 rounded-sm text-label normal-case tracking-normal",
  md: "size-6 rounded-md text-meta",
  lg: "size-8 rounded-md text-ui",
} as const;

type AgentAvatarProps = {
  name: string;
  color: AgentColor;
  /** sm 20 px (meta rows), md 24 px (rows, default), lg 32 px (cards, editor). */
  size?: keyof typeof TILE_SIZE;
  className?: string;
};

/**
 * An agent's identity: a tile tinted with its hue and its initial in that hue. The only
 * place identity colour appears (DESIGN.md: colour is status, except the avatar tile).
 */
export function AgentAvatar({ name, color, size = "md", className }: AgentAvatarProps) {
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-semibold leading-none select-none",
        TILE_SIZE[size],
        HUE[color],
        className,
      )}
    >
      {initial}
    </span>
  );
}

const ENGINE_ICON: Record<string, LucideIcon> = {
  "claude-code": Asterisk,
  codex: Hexagon,
  gemini: Sparkle,
  antigravity: Orbit,
  "grok-build": Slash,
  fake: FlaskConical,
};

type EngineGlyphProps = {
  engineId: string;
  /** The engine's label, read out by screen readers; omit when the label is shown beside it. */
  label?: string;
  size?: "sm" | "md";
  className?: string;
};

/** An engine as a monochrome glyph on a neutral tile. Custom engines get a terminal glyph. */
export function EngineGlyph({ engineId, label, size = "md", className }: EngineGlyphProps) {
  const Icon = ENGINE_ICON[engineId] ?? SquareTerminal;
  return (
    <span
      role="img"
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border border-border bg-surface-2 text-muted-foreground",
        size === "sm" ? "size-5 rounded-sm" : "size-6 rounded-md",
        className,
      )}
    >
      <Icon className={cn("stroke-[1.5]", size === "sm" ? "size-3" : "size-3.5")} />
    </span>
  );
}

/** The Vataha mark: a crew in formation, the lead in the brand colour. */
export function VatahaMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={cn("shrink-0", className)}>
      <g fill="currentColor">
        <circle cx="10" cy="13" r="3" opacity="0.45" />
        <circle cx="54" cy="13" r="3" opacity="0.45" />
        <circle cx="17.33" cy="25.33" r="3.8" opacity="0.65" />
        <circle cx="46.67" cy="25.33" r="3.8" opacity="0.65" />
        <circle cx="24.67" cy="37.67" r="4.6" opacity="0.9" />
        <circle cx="39.33" cy="37.67" r="4.6" opacity="0.9" />
      </g>
      <circle cx="32" cy="50" r="5.5" className="fill-brand" />
    </svg>
  );
}
