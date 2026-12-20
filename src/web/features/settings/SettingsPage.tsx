import { Bot, Folder, GitPullRequest, Plug, SlidersHorizontal, Wrench } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "@/ui/layout";
import { ConnectionsSection } from "./ConnectionsSection";
import { EnginesSection } from "./EnginesSection";
import { GeneralSection } from "./GeneralSection";
import { GitHubSection } from "./GitHubSection";
import { MaintenanceSection } from "./MaintenanceSection";
import { ProjectsSection } from "./ProjectsSection";
import { readSettingsLocation, SETTINGS_SECTIONS, settingsHref } from "./sections";

const icons = {
  general: SlidersHorizontal,
  engines: Bot,
  connections: Plug,
  projects: Folder,
  github: GitPullRequest,
  maintenance: Wrench,
};
const navItem =
  "flex h-9 items-center gap-2 rounded-md px-2.5 text-ui text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground";

/**
 * Settings is a page (DESIGN.md, Settings): a section list on the left, one section on the
 * right, both addressable as `/settings?section=…` (and `&project=<id>` for one project).
 */
export function SettingsPage() {
  const [params] = useSearchParams();
  const { section, projectId } = readSettingsLocation(params);
  const scroller = useRef<HTMLDivElement>(null);
  // Another section or project starts at its top, not where the last one was scrolled to.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on navigation only
  useEffect(() => {
    // Braces matter: newer Chromium returns a promise from scrollTo, which React would call.
    scroller.current?.scrollTo(0, 0);
  }, [section, projectId]);

  return (
    <>
      <PageHeader title="Settings" />
      <div
        ref={scroller}
        data-testid="settings-scroll"
        className="@container min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-5xl gap-10 p-5 @max-2xl:flex-col @max-2xl:gap-5">
          <nav aria-label="Settings sections" className="w-44 shrink-0 @max-2xl:w-full">
            <ul className="sticky top-0 grid gap-1 @max-2xl:grid-cols-2 @max-2xl:border-b @max-2xl:border-border @max-2xl:pb-4 @sm:@max-2xl:grid-cols-3">
              {SETTINGS_SECTIONS.map((item) => {
                const Icon = icons[item.id];
                return (
                  <li key={item.id}>
                    <Link
                      to={settingsHref(item.id)}
                      aria-current={item.id === section ? "page" : undefined}
                      className={navItem}
                    >
                      <Icon aria-hidden className="size-4 stroke-[1.5]" /> {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="min-w-0 max-w-[720px] flex-1 pb-10">
            {section === "maintenance" && <MaintenanceSection />}
            {section === "general" && <GeneralSection />}
            {section === "engines" && <EnginesSection />}
            {section === "connections" && <ConnectionsSection />}
            {section === "projects" && <ProjectsSection projectId={projectId} />}
            {section === "github" && <GitHubSection />}
            {/* "Rules and limits" (DESIGN.md) joins this list when its stream lands. */}
          </div>
        </div>
      </div>
    </>
  );
}
