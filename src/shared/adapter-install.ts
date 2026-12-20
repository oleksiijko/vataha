import { z } from "zod";

const packageNameSchema = z.string().regex(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/);
export const lockedPackageSchema = z.tuple([
  z.string(),
  z.literal(""),
  z.object({
    dependencies: z.record(packageNameSchema, z.string()).optional(),
    peerDependencies: z.record(packageNameSchema, z.string()).optional(),
    optionalPeers: z.array(z.string()).optional(),
  }),
  z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/),
]);
export const adapterLockSchema = z.object({ packages: z.record(z.string(), z.unknown()) });
export const npmManifestSchema = z.object({ name: packageNameSchema, version: z.string() });
export const adapterProgressSchema = z.object({
  state: z.enum(["missing", "downloading", "ready", "error"]),
  message: z.string(),
  receivedBytes: z.number().nonnegative(),
  totalBytes: z.number().positive().nullable(),
});
export type AdapterProgress = z.infer<typeof adapterProgressSchema>;
