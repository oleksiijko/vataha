import { ToggleGroup } from "radix-ui";
import { cn } from "@/lib/utils";

type Option<V extends string> = { value: V; label: string };

type SegmentedProps<V extends string> = {
  /** Two or three choices, e.g. "Board | Floor" or "7 days | 30 days". */
  options: readonly [Option<V>, Option<V>] | readonly [Option<V>, Option<V>, Option<V>];
  value: V;
  onValueChange: (value: V) => void;
  /** What the switch chooses between, read out as the group's name. */
  label: string;
  /** `title` doubles as the page title (text-title); `default` sits in a toolbar. */
  size?: "default" | "title";
  /** Locks every option; say why in the element `aria-describedby` names. */
  disabled?: boolean;
  "aria-describedby"?: string;
  className?: string;
};

/**
 * A two- or three-way switch. Radio-group semantics: Tab enters at the selected option,
 * arrow keys move between options, Enter or Space picks one. The selection is ink on a
 * surface step; the rest are muted. Picking the selected option again changes nothing.
 */
export function Segmented<V extends string>({
  options,
  value,
  onValueChange,
  label,
  size = "default",
  disabled = false,
  "aria-describedby": describedBy,
  className,
}: SegmentedProps<V>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => {
        const option = options.find((o) => o.value === next);
        if (option) onValueChange(option.value);
      }}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-lg border border-border bg-surface-2 p-0.5",
        className,
      )}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className={cn(
            "cursor-pointer rounded-md px-2.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 data-[state=on]:bg-raised data-[state=on]:text-foreground data-[state=on]:shadow-xs data-[state=on]:ring-1 data-[state=on]:ring-border",
            size === "title" ? "h-8 text-title-sm" : "h-7 font-medium text-ui",
          )}
        >
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
