import { z } from "zod";
import { visibleAs } from "./contracts";
import { repositoryPathSchema } from "./git-hosting";
import { issueCommentSchema } from "./issue";
import { PULL_REQUEST_BODY_MAX } from "./limits";
import { revisionInputSchema } from "./revision";

const threadHash = z.string().regex(/^[0-9a-f]{64}$/);
const commentId = z.number().int().positive();
const sha = z.string().regex(/^[0-9a-f]{40}$/i);
export const githubPullHeadSchema = z.object({
  number: z.number().int().positive(),
  head: z.object({ sha }),
});

const entrySchema = z.object({
  kind: z.enum(["comment", "inline", "review", "check", "status"]),
  id: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  location: z.string().optional(),
  state: z.string().optional(),
  at: z.string().optional(),
  replyTo: commentId.optional(),
  threadHash: threadHash.optional(),
});
export type FeedbackEntry = z.infer<typeof entrySchema>;
export const pullFeedbackSchema = z.object({
  repo: repositoryPathSchema,
  number: z.number().int().positive(),
  headSha: sha,
  entries: z.array(entrySchema),
  warnings: z.array(z.string()),
});
export type PullFeedback = z.infer<typeof pullFeedbackSchema>;

export const replyBodySchema = z
  .string()
  .trim()
  .min(1, "Write a reply first.")
  .max(PULL_REQUEST_BODY_MAX, `Use at most ${PULL_REQUEST_BODY_MAX} characters.`)
  .superRefine(visibleAs("text"));
export const pullReplySchema = revisionInputSchema.extend({
  repo: repositoryPathSchema,
  number: pullFeedbackSchema.shape.number,
  headSha: sha,
  commentId,
  threadHash,
  body: replyBodySchema,
});
export type PullReply = z.infer<typeof pullReplySchema>;
export const githubReplySchema = z.object({ id: commentId, in_reply_to_id: commentId });
export const postedReplySchema = githubReplySchema.pick({ id: true });
export type PostedReply = z.infer<typeof postedReplySchema>;

// Keep only fields displayed in the review. In particular, omit URLs, diff hunks,
// check logs and app metadata. Links in the dialog are built from the PR identity.
const comment = issueCommentSchema.extend({ id: entrySchema.shape.id });
function discussion(row: z.infer<typeof comment>): FeedbackEntry {
  return {
    kind: "comment",
    id: row.id,
    title: row.user?.login ?? "Deleted user",
    body: row.body ?? "",
    at: row.created_at,
  };
}
export const githubConversation = z.array(comment.transform(discussion));

const inline = comment.extend({
  path: z.string(),
  line: z.number().int().positive().nullish(),
  original_line: z.number().int().positive().nullish(),
  side: z.enum(["LEFT", "RIGHT"]).nullish(),
  subject_type: z.string().optional(),
  in_reply_to_id: commentId.optional(),
});
export const githubInline = z.array(
  inline.transform((row): FeedbackEntry => {
    const line = row.line ?? row.original_line;
    const location =
      line == null || row.subject_type === "file"
        ? row.path
        : `${row.path}:${line}${!row.line ? " (original)" : row.side === "LEFT" ? " (old)" : ""}`;
    return { ...discussion(row), kind: "inline", location, replyTo: row.in_reply_to_id };
  }),
);

const review = comment.omit({ created_at: true }).extend({
  state: z.string(),
  submitted_at: z.string().nullish(),
});
export const githubReviews = z.array(review).transform((rows) =>
  rows.flatMap((row): FeedbackEntry[] => {
    const state = row.state.toLowerCase();
    if (state === "pending" || (state === "commented" && !row.body?.trim())) return [];
    return [
      {
        kind: "review",
        id: row.id,
        title: row.user?.login ?? "Deleted user",
        body: row.body ?? "",
        at: row.submitted_at ?? undefined,
        state,
      },
    ];
  }),
);
const check = z.object({
  id: entrySchema.shape.id,
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
});
export const githubChecks = z.object({ check_runs: z.array(check) }).transform(({ check_runs }) =>
  check_runs.map(
    (row): FeedbackEntry => ({
      kind: "check",
      id: row.id,
      title: row.name,
      state: row.conclusion ?? row.status,
      body: "",
    }),
  ),
);
const status = z.object({
  id: entrySchema.shape.id,
  context: z.string(),
  state: z.string(),
  description: z.string().nullable(),
});
export const githubStatuses = z.object({ statuses: z.array(status) }).transform(({ statuses }) =>
  statuses.map(
    (row): FeedbackEntry => ({
      kind: "status",
      id: row.id,
      title: row.context,
      state: row.state,
      body: row.description ?? "",
    }),
  ),
);
