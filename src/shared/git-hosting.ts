import { z } from "zod";
import { revisionSchema } from "./revision";

export const hostingProviderSchema = z.enum(["github", "gitlab", "bitbucket"]);
export const hostingHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[1-9][0-9]{0,4})?$/,
    "Use a hostname, optionally with an HTTPS port, without a URL path.",
  )
  .refine((host) => URL.canParse(`https://${host}`), "Use a valid HTTPS hostname and port.")
  .transform((host) => new URL(`https://${host}`).host);
export const repositoryPathSchema = z
  .string()
  .regex(/^[\w.-]+(?:\/[\w.-]+)+$/)
  .refine((path) => path.split("/").every((part) => part !== "." && part !== ".."));
export const hostingConnectionSchema = z.object({
  host: hostingHostSchema,
  provider: hostingProviderSchema,
  revision: revisionSchema,
  saved: z.boolean(),
  username: z.string().trim().max(320),
});
export type HostingConnection = z.infer<typeof hostingConnectionSchema>;
export const hostingSaveSchema = hostingConnectionSchema
  .omit({ revision: true, saved: true })
  .extend({
    expectedRevision: revisionSchema,
    token: z
      .string()
      .trim()
      .min(1, "Paste a token first.")
      .max(4096)
      .regex(/^[\x21-\x7e]+$/),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      (input.provider === "github" && input.host !== "github.com") ||
      (input.provider === "bitbucket" && input.host !== "bitbucket.org") ||
      (input.provider === "gitlab" && ["github.com", "bitbucket.org"].includes(input.host))
    )
      ctx.addIssue({
        code: "custom",
        message: "Choose the provider matching this host.",
        path: ["host"],
      });
    if (input.provider === "bitbucket" && !z.email().safeParse(input.username).success)
      ctx.addIssue({
        code: "custom",
        message: "Enter your Atlassian account email.",
        path: ["username"],
      });
  });
export type HostingSave = z.infer<typeof hostingSaveSchema>;
export const hostingForgetSchema = z.object({
  host: hostingHostSchema,
  expectedRevision: revisionSchema,
});
export const hostingConnectionsSchema = z.array(hostingConnectionSchema);
export const hostingSecretSchema = hostingConnectionSchema
  .omit({ saved: true })
  .extend({ token: z.string().nullable() });

const httpsLink = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password;
});
export const gitlabProjectSchema = z.object({
  id: z.number().int(),
  path_with_namespace: repositoryPathSchema,
  default_branch: z.string().min(1),
  forked_from_project: z
    .object({ path_with_namespace: repositoryPathSchema })
    .optional()
    .nullable(),
});
export const bitbucketRepoSchema = z.object({
  full_name: repositoryPathSchema,
  mainbranch: z.object({ name: z.string().min(1) }).nullable(),
  parent: z.object({ full_name: repositoryPathSchema }).optional().nullable(),
});
export const gitlabPullSchema = z.object({
  iid: z.number().int().positive(),
  web_url: httpsLink,
  title: z.string(),
  target_branch: z.string(),
  state: z.enum(["opened", "closed", "merged", "locked"]),
  source_project_id: z.number().int().optional(),
});
export const bitbucketPullSchema = z.object({
  id: z.number().int().positive(),
  links: z.object({ html: z.object({ href: httpsLink }) }),
  title: z.string(),
  destination: z.object({ branch: z.object({ name: z.string() }) }),
  state: z.enum(["OPEN", "MERGED", "DECLINED", "SUPERSEDED"]),
});
export const gitlabNoteSchema = z.object({
  id: z.number().int(),
  body: z.string(),
  author: z.object({ username: z.string() }).nullable(),
  created_at: z.string(),
  system: z.boolean().optional(),
});
export const gitlabIssueSchema = gitlabNoteSchema.omit({ body: true, system: true }).extend({
  iid: z.number().int().positive(),
  title: z.string(),
  description: z.string().nullable(),
  web_url: httpsLink,
  labels: z.array(z.string()),
});
export const bitbucketPageSchema = z.object({
  values: z.array(z.unknown()),
  next: httpsLink.optional(),
});

export const githubRepositorySchema = z.object({
  default_branch: z.string().min(1),
  fork: z.boolean().optional(),
  parent: z.object({ full_name: repositoryPathSchema }).optional(),
});

export const HOSTING_TARGET_CHANGED =
  "The upstream repository changed. Reload the pull request draft before continuing.";
