import { cn } from "@/lib/utils";
import { AgentAvatar } from "@/ui/identity";
import type { MemberInfo } from "./members";

const NEUTRAL_SIZE = {
  sm: "size-5 rounded-sm text-label normal-case tracking-normal",
  md: "size-6 rounded-md text-meta",
} as const;

/** A member's agent tile; a neutral tile with the handle's initial when the task has no agent. */
export function MemberAvatar({
  member,
  size = "md",
  className,
}: {
  member: Pick<MemberInfo, "agent" | "handle" | "name">;
  size?: "sm" | "md";
  className?: string;
}) {
  if (member.agent) {
    return (
      <AgentAvatar
        name={member.agent.name}
        color={member.agent.color}
        size={size}
        className={className}
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={member.name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border border-border bg-surface-2 font-semibold text-muted-foreground leading-none select-none",
        NEUTRAL_SIZE[size],
        className,
      )}
    >
      {Array.from(member.handle)[0]?.toUpperCase() ?? "?"}
    </span>
  );
}

/** The user: one coral dot on a neutral tile, the brand colour's only use besides the logo. */
export function UserMark({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="You"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-surface-2",
        className,
      )}
    >
      <span className="size-2 rounded-full bg-brand" />
    </span>
  );
}
