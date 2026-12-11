import { Download, Share2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Dialog } from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ExportBundle } from "./ExportBundle";
import { ImportBundle } from "./ImportBundle";

/** Agents and Flows share the same bundle format and the same review flow. */
export function BundleActions() {
  const [mode, setMode] = useState<"export" | "import" | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const dirty = useRef(false);
  const guard = useGuardedAction();
  const close = () => {
    dirty.current = false;
    setMode(null);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            <Share2 />
            Share
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setMode("export")}>
            <Download />
            Export…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setMode("import")}>
            <Upload />
            Import…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={mode !== null}
        onOpenChange={(open) => {
          if (open || guard.isRunning()) return;
          if (dirty.current) setDiscarding(true);
          else close();
        }}
      >
        {mode === "export" && <ExportBundle onClose={close} />}
        {mode === "import" && (
          <ImportBundle
            guard={guard}
            onClose={close}
            onDirtyChange={(next) => {
              dirty.current = next;
            }}
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title="Discard this import?"
        confirmLabel="Discard import"
        onConfirm={async () => {
          setDiscarding(false);
          close();
        }}
      >
        <p>Nothing has been imported. The pasted or selected bundle will be discarded.</p>
      </ConfirmDialog>
    </>
  );
}
