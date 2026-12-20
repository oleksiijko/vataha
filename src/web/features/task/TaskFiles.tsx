import { createContext, use, useEffect, useState } from "react";
import { api, readTaskFile } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";

export const TaskFilesContext = createContext<string | null>(null);

export function isLocalFile(path: string): boolean {
  return (
    !!path &&
    !path.startsWith("#") &&
    (!/^[a-z][a-z\d+.-]*:/i.test(path) ||
      path.startsWith("file:") ||
      /^[A-Za-z]:[\\/]/.test(path)) &&
    !path.startsWith("//")
  );
}

export function TaskImage({ src, alt }: { src: string; alt: string }) {
  const taskId = use(TaskFilesContext);
  const [allowed, setAllowed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const local = isLocalFile(src);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry repeats the local read
  useEffect(() => {
    setFailed(false);
    setUrl(null);
    setAllowed(false);
    if (!local || !taskId) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    void readTaskFile(taskId, src, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob.type.startsWith("image/")) {
          setFailed(true);
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setFailed(true);
          toastFailure("Could not preview the image", error);
        }
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [taskId, src, local, attempt]);
  if (local && !taskId) return <span className="text-muted-foreground">[image: {alt || src}]</span>;
  if (failed)
    return (
      <span className="text-muted-foreground">
        Image unavailable: {alt || src}{" "}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setFailed(false);
            if (local) setAttempt((value) => value + 1);
          }}
        >
          Try again
        </Button>
      </span>
    );
  if (!local && !/^https:\/\//i.test(src))
    return <span className="text-muted-foreground">Unsupported image: {alt || src}</span>;
  if (!local && !allowed)
    return (
      <Button size="sm" variant="outline" title={src} onClick={() => setAllowed(true)}>
        Load remote image{alt ? `: ${alt}` : ""}
      </Button>
    );
  if (local && !url)
    return (
      <span role="status" className="text-muted-foreground">
        Loading image…
      </span>
    );
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-2">
      <img
        src={local ? (url ?? "") : src}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="max-h-96 max-w-full rounded-md border border-border object-contain"
        loading="lazy"
      />
      {local && taskId && <FileTile path={src} />}
    </span>
  );
}

export function FileTile({
  path,
  name,
  taskId: given,
}: {
  path: string;
  name?: string;
  taskId?: string;
}) {
  const reveal = useGuardedAction();
  const context = use(TaskFilesContext);
  const taskId = given ?? context;
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{
    url: string;
    text: string | null;
    image: boolean;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const label = name || path.split(/[\\/]/).at(-1) || path;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly repeats the authenticated read
  useEffect(() => {
    if (!open || !taskId) return;
    const controller = new AbortController();
    let url: string | null = null;
    setError(null);
    setPreview(null);
    void readTaskFile(taskId, path, controller.signal)
      .then(async (blob) => {
        const bytes = blob.type.startsWith("image/")
          ? null
          : new Uint8Array(await blob.arrayBuffer());
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        let text: string | null = null;
        if (bytes && bytes.length <= 100_000 && !bytes.includes(0)) {
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            text = null;
          }
        }
        setPreview({ url, text, image: blob.type.startsWith("image/") });
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, taskId, path, attempt]);
  if (!taskId) return <span>{label}</span>;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-ui">
      <span className="max-w-48 truncate" title={path}>
        {label}
      </span>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setPreview(null);
          setError(null);
          setOpen(true);
        }}
      >
        Open
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={reveal.busy}
        onClick={() =>
          void reveal.run(
            () => api.composer.reveal(taskId, path),
            (failure) => toastFailure("Could not reveal the file", failure),
          )
        }
      >
        {reveal.busy ? "Revealing…" : "Reveal"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>{label}</DialogTitle>
          {error ? (
            <div role="alert">
              <FailureMessage failure={describeFailure(error)} />
              <Button variant="ghost" onClick={() => setAttempt((value) => value + 1)}>
                Try again
              </Button>
            </div>
          ) : !preview ? (
            <p role="status">Reading file…</p>
          ) : (
            <>
              {preview.text !== null ? (
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap font-mono text-mono">
                  {preview.text}
                </pre>
              ) : preview.image ? (
                <img src={preview.url} alt={label} className="max-h-96 max-w-full object-contain" />
              ) : (
                <p className="text-ui text-muted-foreground">Download this file to open it.</p>
              )}
              <a href={preview.url} download={label} className="text-ui underline">
                Download file
              </a>
            </>
          )}
        </DialogContent>
      </Dialog>
    </span>
  );
}

export function SentFiles({ paths }: { paths: string[] }) {
  const unique = [...new Set(paths.filter(isLocalFile))];
  if (!unique.length) return null;
  return (
    <div className="mt-3 rounded-md border border-border p-3">
      <p className="mb-2 text-meta text-muted-foreground">
        {unique.length} {unique.length === 1 ? "file" : "files"}
      </p>
      <div className="flex flex-wrap gap-2">
        {unique.map((path) => (
          <FileTile key={path} path={path} />
        ))}
      </div>
    </div>
  );
}
