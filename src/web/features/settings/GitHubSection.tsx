import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { HOSTING_KEY, HostingForm } from "./HostingForm";
import { Callout, SectionHeader, SettingGroup } from "./parts";
import { SETTINGS_SECTIONS } from "./sections";

export function GitHubSection() {
  const connections = useQuery({
    queryKey: HOSTING_KEY,
    queryFn: ({ signal }) => api.hosting.list(signal),
    refetchOnMount: "always",
  });
  return (
    <section aria-labelledby="settings-github">
      <SectionHeader
        id="settings-github"
        title={SETTINGS_SECTIONS[4].label}
        description={SETTINGS_SECTIONS[4].description}
        help={
          <Hint label="About Git hosting">
            Tokens are write-only and stored locally like the GitHub token. GitLab needs api for
            merge requests and read_repository for cloning. Bitbucket API tokens use your Atlassian
            email. Bitbucket no longer supports app passwords or native issues. Fork requests target
            the upstream repository. SSH and pushes use git’s sign-in.
          </Hint>
        }
      />
      {connections.isPending ? (
        <SettingGroup role="status">Loading connections…</SettingGroup>
      ) : !connections.data ? (
        <Callout tone="danger" role="alert">
          <FailureMessage failure={describeFailure(connections.error)} />
          <Button variant="outline" onClick={() => void connections.refetch()}>
            Try again
          </Button>
        </Callout>
      ) : (
        <>
          {connections.error && (
            <Callout tone="danger" role="alert">
              <FailureMessage failure={describeFailure(connections.error)} />
              <Button variant="outline" onClick={() => void connections.refetch()}>
                Reload connections
              </Button>
            </Callout>
          )}
          <HostingForm connections={connections.data} />
        </>
      )}
    </section>
  );
}
