import { z } from "zod";
import { configFromEnv, startCore } from "../src/core/main";
import { onStopSignal } from "../src/core/platform/process";

// Each browser owns a fake host. The production provider parser and HTTP transport
// still run; only the destination is redirected away from real hosting services.
const labInput = z.object({
  title: z.string(),
  description: z.string(),
  source_branch: z.string(),
  target_branch: z.string(),
  target_project_id: z.number(),
});
const branch = z.object({
  branch: z.object({ name: z.string() }),
  repository: z.object({ full_name: z.string() }),
});
const bucketInput = z.object({
  title: z.string(),
  description: z.string(),
  source: branch,
  destination: branch,
});

if (
  !process.env.VATAHA_E2E_DATA_DIR ||
  !process.env.VATAHA_DATA_DIR ||
  process.env.VATAHA_FAKE_ENGINE !== "1"
) {
  throw new Error("Hosting fixtures require temporary data and fake engines.");
}
const pulls = new Map<string, unknown>();
const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    try {
      const path = new URL(request.url).pathname;
      const lab = path.startsWith("/api/v4/");
      const match = lab
        ? /^\/api\/v4\/projects\/([^/]+)(.*)$/.exec(path)
        : /^\/2.0\/repositories\/([^/]+\/[^/]+)(.*)$/.exec(path);
      if (!match) return Response.json({ error: "Unknown fake host path" }, { status: 404 });
      const repo = decodeURIComponent(match[1] ?? "");
      const suffix = match[2] ?? "";
      const fork = repo.startsWith("person/");
      const target = fork ? repo.replace(/^person\//, "team/") : repo;
      const hasCredential = lab
        ? request.headers.has("private-token")
        : request.headers.has("authorization");
      if (!hasCredential)
        return Response.json({ error: "Missing test credential" }, { status: 401 });
      if (suffix.includes("/merge_requests") || suffix.includes("/pullrequests")) {
        if (request.method === "POST") {
          const raw: unknown = await request.json();
          let title: string;
          let base: string;
          if (lab) {
            const input = labInput.parse(raw);
            if (input.target_project_id !== 2) throw new Error("Wrong merge request destination");
            title = input.title;
            base = input.target_branch;
          } else {
            const input = bucketInput.parse(raw);
            if (
              input.destination.repository.full_name !== repo ||
              input.source.repository.full_name.replace(/^person\//, "team/") !== repo
            )
              throw new Error("Wrong pull request destination");
            title = input.title;
            base = input.destination.branch.name;
          }
          const result = lab
            ? {
                iid: 7,
                web_url: `https://gitlab.com/${target}/-/merge_requests/7`,
                title,
                target_branch: base,
                state: "opened",
                source_project_id: fork ? 1 : 2,
              }
            : {
                id: 7,
                links: { html: { href: `https://bitbucket.org/${target}/pull-requests/7` } },
                title,
                destination: { branch: { name: base } },
                state: "OPEN",
              };
          pulls.set(`${lab}:${target}`, result);
          return Response.json(result, { status: 201 });
        }
        const pull = pulls.get(`${lab}:${target}`);
        if (suffix.endsWith("/7")) return Response.json(pull ?? {}, { status: pull ? 200 : 404 });
        return Response.json(lab ? (pull ? [pull] : []) : { values: pull ? [pull] : [] });
      }
      if (suffix.includes("/branches/")) return Response.json({ name: "main" });
      return Response.json(
        lab
          ? {
              id: fork ? 1 : 2,
              path_with_namespace: repo,
              default_branch: "main",
              ...(fork ? { forked_from_project: { path_with_namespace: target } } : {}),
            }
          : {
              full_name: repo,
              mainbranch: { name: "main" },
              ...(fork ? { parent: { full_name: target } } : {}),
            },
      );
    } catch (error) {
      console.error(
        "Fake hosting request failed:",
        error instanceof Error ? error.message : "Unknown error",
      );
      return Response.json({ error: "Invalid fake host request" }, { status: 400 });
    }
  },
});
try {
  const core = await startCore(configFromEnv(), {
    hostingRequest: (url, init) => {
      const source = new URL(url);
      if (!["gitlab.com", "api.bitbucket.org"].includes(source.hostname))
        throw new Error("Unexpected test host");
      return fetch(`http://127.0.0.1:${fake.port}${source.pathname}${source.search}`, init);
    },
  });
  let stopping = false;
  onStopSignal(() => {
    if (stopping) return;
    stopping = true;
    Promise.all([core.stop(), fake.stop(true)]).then(
      () => process.exit(0),
      (error: unknown) => {
        console.error("Hosting fixtures did not stop cleanly:", error);
        process.exit(1);
      },
    );
  });
} catch (error) {
  await fake.stop(true);
  console.error("Hosting test core failed:", error);
  process.exitCode = 1;
}
