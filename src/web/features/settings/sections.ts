/** The Settings sections, in the order of the section list (DESIGN.md, Settings). */
export const SETTINGS_SECTIONS = [
  { id: "general", label: "General", description: "Look, notifications and defaults." },
  {
    id: "engines",
    label: "Engines",
    description: "The coding-agent programs on this computer that your agents run on.",
  },
  {
    id: "connections",
    label: "Connections",
    description: "Extra tools for your agents, such as an issue tracker or a database.",
  },
  { id: "projects", label: "Projects", description: "Folders where agents work." },
  {
    id: "github",
    label: "Git hosting",
    description: "Connections for pull requests, merge requests, issues and cloning.",
  },
  {
    id: "maintenance",
    label: "Maintenance",
    description: "Archived history and database storage.",
  },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

const isSection = (value: string | null): value is SettingsSectionId =>
  SETTINGS_SECTIONS.some((section) => section.id === value);

/**
 * Where `/settings?section=…&project=…` points. An unknown or missing section is General;
 * `project` counts only in Projects, so a stale link never opens a project elsewhere.
 */
export function readSettingsLocation(params: URLSearchParams): {
  section: SettingsSectionId;
  projectId: string | null;
} {
  const raw = params.get("section");
  const section = isSection(raw) ? raw : "general";
  const project = params.get("project");
  return { section, projectId: section === "projects" && project ? project : null };
}

/** The link to a section, or to one project in Projects. Other screens link here. */
export function settingsHref(section: SettingsSectionId, projectId?: string): string {
  const params = new URLSearchParams({ section });
  if (projectId && section === "projects") params.set("project", projectId);
  return `/settings?${params.toString()}`;
}
