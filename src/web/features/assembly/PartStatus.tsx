import type { PartState } from "@shared/contracts";
import { CheckIcon } from "lucide-react";
import { Badge } from "@/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { PART_STATE } from "./model";

export function PartStatus({ state }: { state: PartState }) {
  const status = PART_STATE[state];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant={status.tone} tabIndex={0}>
          {state === "landed" && <CheckIcon aria-hidden />}
          {status.label}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{status.hint}</TooltipContent>
    </Tooltip>
  );
}
