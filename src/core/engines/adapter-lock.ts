import { adapterLockSchema, lockedPackageSchema } from "@shared/adapter-install";

export interface AdapterPackage {
  name: string;
  version: string;
  integrity: string;
  path: string;
}
export interface AdapterPlan {
  name: string;
  version: string;
  packages: AdapterPackage[];
  entry: string;
  executable: boolean;
  approximateMB: number;
}

/** Bun's text lockfile is JSON with comments/trailing commas, not executable code. */
export function adapterPlans(text: string, platform: string): Record<string, AdapterPlan> {
  const lock = adapterLockSchema.parse(Bun.JSON5.parse(text));
  function plan(name: string, entry: string, approximateMB: number, native?: string): AdapterPlan {
    const packages = new Map<string, AdapterPackage>();
    function visit(key: string): void {
      if (packages.has(key)) return;
      const [specifier, , metadata, integrity] = lockedPackageSchema.parse(lock.packages[key]);
      const at = specifier.lastIndexOf("@");
      const packageName = specifier.slice(0, at);
      const version = specifier.slice(at + 1);
      if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[\w.-]+)?$/.test(version))
        throw new Error(`Adapter dependency is not pinned: ${specifier}`);
      const ancestors = key.match(/(?:@[^/]+\/)?[^/]+/g) ?? [];
      if (
        ancestors.some(
          (name) => !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name),
        ) ||
        ancestors.at(-1) !== packageName
      )
        throw new Error(`Invalid lockfile key: ${key}`);
      packages.set(key, {
        name: packageName,
        version,
        integrity,
        path: `node_modules/${ancestors.join("/node_modules/")}`,
      });
      const dependencies = {
        ...metadata.dependencies,
        ...Object.fromEntries(
          Object.entries(metadata.peerDependencies ?? {}).filter(
            ([peer]) => !metadata.optionalPeers?.includes(peer),
          ),
        ),
      };
      for (const dependency of Object.keys(dependencies)) {
        const scopes = [...ancestors];
        let resolved: string | undefined;
        while (scopes.length > 0) {
          const candidate = `${scopes.join("/")}/${dependency}`;
          if (candidate in lock.packages) {
            resolved = candidate;
            break;
          }
          scopes.pop();
        }
        visit(resolved ?? dependency);
      }
    }
    visit(name);
    if (native) visit(native);
    const root = packages.get(name);
    if (!root) throw new Error(`Missing adapter ${name}`);
    return {
      name,
      version: root.version,
      packages: [...packages.values()],
      entry: `${root.path}/${entry}`,
      executable: !entry.endsWith(".js"),
      approximateMB,
    };
  }
  const extension = platform.startsWith("win32") ? ".exe" : "";
  return {
    "claude-code": plan(
      "@agentclientprotocol/claude-agent-acp",
      "dist/index.js",
      300,
      `@anthropic-ai/claude-agent-sdk-${platform}`,
    ),
    codex: plan(`@zed-industries/codex-acp-${platform}`, `bin/codex-acp${extension}`, 180),
  };
}
