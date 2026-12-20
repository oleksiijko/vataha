import { findAtTokens } from "@shared/at-refs";
import { ATTACHMENT_FOLDER } from "@shared/composer-tools";
import { Button } from "@/ui/button";
import { FileTile } from "./TaskFiles";

export function Attachments({
  taskId,
  text,
  onChange,
}: {
  taskId: string;
  text: string;
  onChange: (text: string) => void;
}) {
  const tokens = findAtTokens(text).filter((token) =>
    token.path.startsWith(`${ATTACHMENT_FOLDER}/`),
  );
  if (!tokens.length) return null;
  return (
    <div className="flex flex-wrap gap-2 px-3 py-2">
      {tokens.map((token) => (
        <span key={token.start} className="inline-flex items-center">
          <FileTile path={token.path} taskId={taskId} />
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Remove ${token.path.split("/").at(-1)}`}
            onClick={() => onChange(text.slice(0, token.start) + text.slice(token.end))}
          >
            ×
          </Button>
        </span>
      ))}
    </div>
  );
}
