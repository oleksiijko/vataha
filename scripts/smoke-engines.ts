#!/usr/bin/env bun
/**
 * Opt-in smoke test of the real built-in engines: `bun scripts/smoke-engines.ts`.
 * For each installed engine it opens a session in a new temp folder, sends one prompt asking
 * for the single word OK, and reports pass or fail with the engine's error text. It sends
 * exactly one prompt per engine and never retries. Not part of `bun run check`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpSession } from "../src/core/engines/acp-session";
import { detectEngine, messageOf } from "../src/core/engines/detect";
import { builtinEngines } from "../src/core/engines/registry";

const PROMPT = "Reply with the single word OK and nothing else. Do not use any tools.";
const TURN_TIMEOUT_MS = 180_000;

interface Result {
  engine: string;
  outcome: "pass" | "fail" | "not installed";
  detail: string;
}

async function smoke(entry: ReturnType<typeof builtinEngines>[number]): Promise<Result> {
  const { definition } = entry;
  const status = await detectEngine(definition, entry.versionArgs);
  if (!status.installed) {
    return { engine: definition.id, outcome: "not installed", detail: status.problem ?? "" };
  }
  const cwd = mkdtempSync(join(tmpdir(), `vataha-smoke-${definition.id}-`));
  let reply = "";
  let session: AcpSession | null = null;
  const started = Date.now();
  try {
    const opened = await AcpSession.open({
      launch: definition.launch,
      cwd,
      mcpServers: [],
      resumeId: null,
      model: null,
      mode: null,
      handlers: {
        onEvent: (event) => {
          if (event.type === "text" && event.kind === "agent_message") reply += event.text;
        },
        // The prompt needs no tools; refuse anything the engine asks for.
        onPermission: async () => null,
        onExit: () => {},
      },
    });
    session = opened.session;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${TURN_TIMEOUT_MS / 1000} s`)),
        TURN_TIMEOUT_MS,
      );
    });
    const result = await Promise.race([opened.session.prompt([PROMPT]), timeout]).finally(() =>
      clearTimeout(timer),
    );
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const said = reply.trim();
    const ok = result.stopReason === "end_turn" && /\bok\b/i.test(said);
    return {
      engine: definition.id,
      outcome: ok ? "pass" : "fail",
      detail: `${status.version ?? "?"}; stop ${result.stopReason}; replied ${JSON.stringify(said.slice(0, 80))} in ${seconds} s`,
    };
  } catch (error) {
    return {
      engine: definition.id,
      outcome: "fail",
      detail: `${status.version ?? "?"}; ${messageOf(error)}`,
    };
  } finally {
    await session?.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

const results: Result[] = [];
for (const entry of builtinEngines({})) {
  process.stdout.write(`${entry.definition.id}… `);
  const result = await smoke(entry);
  console.log(`${result.outcome}: ${result.detail}`);
  results.push(result);
}
const failed = results.filter((r) => r.outcome === "fail");
console.log(
  `\n${results.filter((r) => r.outcome === "pass").length} passed, ${failed.length} failed, ${results.filter((r) => r.outcome === "not installed").length} not installed`,
);
process.exit(failed.length > 0 ? 1 : 0);
