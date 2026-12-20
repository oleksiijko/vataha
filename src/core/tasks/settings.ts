// /api/settings (docs/ARCHITECTURE.md, section 12). Only the keys below are readable or
// writable here; other services keep their own keys (custom engines, for example) private.

import { engineIdSchema, idSchema, type Settings, settingValueSchema } from "@shared/contracts";
import { retentionDaysSchema } from "@shared/maintenance";
import { providerResumeSettingsSchema } from "@shared/provider-limit";
import { revisionSchema } from "@shared/revision";
import { z } from "zod";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getAgent, getSetting } from "../db/rows";
import { HttpError, json, type RouteModule, readBody } from "../http/server";

/** Every user-editable setting and the values it accepts. */
export const SETTINGS = {
  archivedHistoryRetentionDays: retentionDaysSchema,
  providerResume: providerResumeSettingsSchema,
  /** The agent a new task gets when none was chosen and no task was created before. */
  defaultAgentId: idSchema.nullable(),
  /** Section 19: browser notifications when something needs the user; off until turned on. */
  notifications: z.boolean(),
  /** Home's onboarding can be hidden without inventing completion state. */
  getStartedDismissed: z.boolean(),
  /** The engine of the setup chat; the first installed engine when unset or not installed. */
  defaultEngineId: engineIdSchema.nullable(),
} satisfies Record<string, z.ZodType>;

type SettingKey = keyof typeof SETTINGS;
const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);

export function settingsRoutes(deps: { db: Db; onProviderResumeChange?: () => void }): RouteModule {
  const { db } = deps;
  const read = (): Settings => {
    const settings: Settings = { revision: settingsRevision(db) };
    for (const key of Object.keys(SETTINGS)) {
      const value = getSetting(db, key);
      if (value !== undefined) settings[key] = value;
    }
    return settings;
  };

  return [
    { method: "GET", path: "/api/settings", handler: () => json(read()) },
    {
      method: "PUT",
      path: "/api/settings/:key",
      handler: async ({ req, params }) => {
        const key = params.key ?? "";
        if (!isSettingKey(key)) throw new HttpError(404, `There is no setting "${key}".`);
        const { value, expectedRevision } = await readBody(req, settingValueSchema);
        const parsed = SETTINGS[key].safeParse(value);
        if (!parsed.success) throw new HttpError(400, `${key}: ${z.prettifyError(parsed.error)}`);
        if (
          key === "defaultAgentId" &&
          typeof parsed.data === "string" &&
          !getAgent(db, parsed.data)
        ) {
          throw new HttpError(400, "defaultAgentId: no such agent.");
        }
        transaction(db, () => {
          advanceSettingsRevision(db, expectedRevision);
          db.query(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          ).run(
            key,
            JSON.stringify(
              key === "providerResume"
                ? {
                    ...providerResumeSettingsSchema.parse(parsed.data),
                    revision: settingsRevision(db),
                  }
                : parsed.data,
            ),
          );
        });
        if (key === "providerResume") deps.onProviderResumeChange?.();
        return json(read());
      },
    },
  ];
}

export function settingsRevision(db: Db): number {
  return revisionSchema.parse(getSetting(db, "settings.revision") ?? 0);
}

/** Must run in the same transaction as the settings or maintenance write. */
export function advanceSettingsRevision(db: Db, expected: number): void {
  const revision = requireRevision(settingsRevision(db), expected);
  db.query(
    "INSERT INTO settings (key, value) VALUES ('settings.revision', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(JSON.stringify(revision));
}
