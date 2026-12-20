import { z } from "zod";

export const packageTargetSchema = z.enum([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "windows-x64",
]);
export type PackageTarget = z.infer<typeof packageTargetSchema>;

export function assetName(target: PackageTarget): string {
  return `vataha-${target}${target.startsWith("windows-") ? ".exe" : ""}`;
}

export function hostTarget(platform: string, arch: string): PackageTarget {
  return packageTargetSchema.parse(`${platform === "win32" ? "windows" : platform}-${arch}`);
}

export const runtimeStateSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  instanceId: z.uuid(),
});
export type RuntimeState = z.infer<typeof runtimeStateSchema>;
export const runtimeIdentitySchema = runtimeStateSchema.omit({ port: true });
export const stopRuntimeSchema = z.object({ instanceId: z.uuid() });
export const autostartInputSchema = z.object({ enabled: z.boolean() });
export const autostartStatusSchema = z.object({
  enabled: z.boolean(),
  files: z.array(z.string()),
  message: z.string(),
});
export type AutostartStatus = z.infer<typeof autostartStatusSchema>;
