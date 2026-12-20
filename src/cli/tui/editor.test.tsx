import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import type { Task } from "@shared/contracts";
import { render } from "ink";
import { eventually } from "../../core/config/test-api";
import { sampleState } from "../../web/app/preview/sample-data";
import type { ApiClient } from "../client";
import { Editor } from "./editor";

test("a rejected send keeps the draft and uses the revision shown when the composer opened", async () => {
  const task = sampleState(Date.now()).tasks[0] as Task;
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {
      return input;
    },
    ref() {},
    unref() {},
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 24 });
  output.resume();
  let sent: unknown;
  let failure: unknown;
  let draft = "Keep this message";
  let submitted = false;
  const api: ApiClient = async (method, path, schema, body) => {
    if (method === "POST") {
      sent = body;
      throw new Error("This changed since you opened it. Reload to see the latest.");
    }
    return schema.parse(path.endsWith("commands") ? [] : { paths: [], truncated: false });
  };
  const app = render(
    <Editor
      api={api}
      task={task}
      draft={draft}
      saveDraft={(text) => {
        draft = text;
      }}
      close={() => {}}
      submitted={() => {
        submitted = true;
      }}
      failed={(error) => {
        failure = error;
      }}
      width={80}
    />,
    {
      stdin: input as unknown as NodeJS.ReadStream,
      stdout: output as unknown as NodeJS.WriteStream,
      stderr: output as unknown as NodeJS.WriteStream,
      patchConsole: false,
      interactive: true,
    },
  );
  try {
    await app.waitUntilRenderFlush();
    input.write("\r");
    await eventually(() => (failure ? true : undefined));
    expect(sent).toEqual({ text: "Keep this message", expectedRevision: task.revision });
    expect(draft).toBe("Keep this message");
    expect(submitted).toBe(false);
  } finally {
    app.unmount();
    app.cleanup();
    input.destroy();
    output.destroy();
  }
});
