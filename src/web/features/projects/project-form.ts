import type { Project, ProjectPatch } from "@shared/contracts";
import { COMMAND_MAX, NAME_MAX, PATH_MAX } from "@shared/limits";
import { changedFields } from "@/lib/changed-fields";

/** The same rule as the core's `pathInput`: absolute on any platform, or under "~/". */
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:[\\/]|~[\\/])/;

export function pathError(path: string): string | null {
  const trimmed = path.trim();
  if (trimmed === "") return "Enter the folder's full path.";
  if (!ABSOLUTE.test(trimmed)) return "Use the full path, starting with / or ~/.";
  if (trimmed.length > PATH_MAX) return "This path is too long.";
  return null;
}

export function nameError(name: string, required: boolean): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return required ? "Give the project a name." : null;
  if (trimmed.length > NAME_MAX) return `Use at most ${NAME_MAX} characters.`;
  return null;
}

/** Setup and check commands are optional, and one line each (`cmd /c` runs only the first). */
export function commandError(command: string): string | null {
  if (/[\r\n\u0085\u2028\u2029]/.test(command)) return "Use one line.";
  if (command.trim().length > COMMAND_MAX) return "This command is too long.";
  return null;
}

export type ProjectForm = { name: string; setupCommand: string; checkCommand: string };
export type ProjectFormErrors = Partial<Record<keyof ProjectForm, string>>;

export const formFromProject = (project: Project): ProjectForm => ({
  name: project.name,
  setupCommand: project.setupCommand ?? "",
  checkCommand: project.checkCommand ?? "",
});

export function validateProjectForm(form: ProjectForm): ProjectFormErrors {
  const errors: ProjectFormErrors = {};
  const name = nameError(form.name, true);
  if (name) errors.name = name;
  const setup = commandError(form.setupCommand);
  if (setup) errors.setupCommand = setup;
  const check = commandError(form.checkCommand);
  if (check) errors.checkCommand = check;
  return errors;
}

const projectValues = (form: ProjectForm): Required<Omit<ProjectPatch, "expectedRevision">> => ({
  name: form.name.trim(),
  setupCommand: form.setupCommand.trim() || null,
  checkCommand: form.checkCommand.trim() || null,
});

/**
 * What the user changed, against `base`, the project as the form was filled from it (not
 * as it is now: another window may have changed it since). An emptied command is sent as
 * null, which removes it.
 */
export function toProjectPatch(form: ProjectForm, base: Project): ProjectPatch | null {
  const patch = changedFields(projectValues(form), projectValues(formFromProject(base)));
  return Object.keys(patch).length > 0 ? patch : null;
}

/** Which field a path in the core's 400 message is about. */
export function projectFieldOf(path: string): keyof ProjectForm | "path" | null {
  if (path === "name" || path === "setupCommand" || path === "checkCommand" || path === "path") {
    return path;
  }
  return null;
}
