// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { open, opendir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { skillEngine } from "@shared/agent-skills";
import { type DiscoveredSkills, type Engine, idSchema, skillNameInput } from "@shared/contracts";
import { SKILL_DISCOVERY_MAX } from "@shared/limits";
import { z } from "zod";
import type { Db } from "../db/db";
import { getProject } from "../db/rows";
import { HttpError, json, type RouteModule, readQuery } from "../http/server";
import type { EngineRegistry } from "./types";

const metadataSchema = z.object({ description: z.string().optional() });
const querySchema = z.object({ projectId: idSchema.optional() });
const HEADER_BYTES = 16_384;

/** Reads only skill headers, never an engine's credentials, settings or plugin configuration. */
export async function discoverSkills(
  engine: Engine,
  projectPath: string | null,
  userHome = homedir(),
): Promise<DiscoveredSkills> {
  const kind = skillEngine(engine);
  const result: DiscoveredSkills = { supported: kind !== null, skills: [], warnings: [] };
  if (kind === null) return result;
  // Fake sessions must never inspect the developer's engine configuration.
  if (kind === "fake" || engine.id.startsWith("fake-")) {
    result.skills.push({
      name: "fixture-review",
      description: "Review changes with the fake engine.",
      source: "builtin",
    });
    return result;
  }
  const relative =
    kind === "claude-code"
      ? [".claude/skills"]
      : kind === "codex"
        ? [".agents/skills", ".codex/skills"]
        : [".cursor/skills", ".claude/skills", ".codex/skills", ".grok/skills", ".agents/skills"];
  const roots: { path: string; source: "user" | "project" | "builtin" }[] = [];
  // Project entries take precedence when a name exists at both levels.
  if (projectPath)
    roots.push(
      ...relative.map((path) => ({ path: join(projectPath, path), source: "project" as const })),
    );
  roots.push(...relative.map((path) => ({ path: join(userHome, path), source: "user" as const })));
  if (kind === "codex")
    roots.push({ path: join(userHome, ".codex/skills/.system"), source: "builtin" });
  if (kind === "cursor")
    roots.push({ path: join(userHome, ".cursor/skills-cursor"), source: "builtin" });
  const seen = new Set<string>();
  let visited = 0;
  for (const root of roots) {
    try {
      const directory = await opendir(root.path);
      for await (const entry of directory) {
        if (++visited > SKILL_DISCOVERY_MAX) {
          result.warnings.push(
            "Only the first 500 skill entries were checked. You can add other names manually.",
          );
          return result;
        }
        if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith("."))
          continue;
        const name = skillNameInput.safeParse(entry.name);
        if (!name.success || seen.has(name.data)) continue;
        const path = join(root.path, entry.name, "SKILL.md");
        try {
          const file = await open(path, "r");
          try {
            if (!(await file.stat()).isFile()) continue;
            const bytes = Buffer.alloc(HEADER_BYTES);
            const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
            const header = bytes.subarray(0, bytesRead).toString("utf8");
            const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(header)?.[1];
            let description = "";
            if (frontmatter) {
              const metadata = metadataSchema.parse(Bun.YAML.parse(frontmatter));
              description = (metadata.description ?? "").slice(0, 1000);
            }
            seen.add(name.data);
            result.skills.push({ name: name.data, description, source: root.source });
          } finally {
            await file.close();
          }
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
          result.warnings.push(
            `Could not read the ${root.source} skill “${entry.name}”. Check its SKILL.md file.`,
          );
        }
      }
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      result.warnings.push(
        `Could not list ${root.source} skills in ${root.path}. Check folder access.`,
      );
    }
  }
  result.skills.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

export function skillRoutes({ db, engines }: { db: Db; engines: EngineRegistry }): RouteModule {
  return [
    {
      method: "GET",
      path: "/api/engines/:id/skills",
      async handler({ params, url }) {
        const engine = engines.get(params.id ?? "");
        if (!engine)
          throw new HttpError(404, "This engine is no longer set up. Choose another engine.");
        const { projectId } = readQuery(url, querySchema);
        const project = projectId ? getProject(db, projectId) : null;
        if (projectId && !project)
          throw new HttpError(404, "This project no longer exists. Choose another project.");
        return json(await discoverSkills(engine, project?.path ?? null));
      },
    },
  ];
}
