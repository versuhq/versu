import { vi } from 'vitest';

/** The Octokit calls `GitHubClient` makes, recorded; releases get a fake URL per tag. */
export function fakeOctokit() {
  return {
    rest: {
      repos: {
        createRelease: vi.fn(async ({ tag_name }: { tag_name: string }) => ({
          data: { html_url: `https://github.test/releases/${tag_name}` },
        })),
      },
      actions: {
        createWorkflowDispatch: vi.fn(async (_params: object) => ({})),
      },
    },
  };
}

export type FakeOctokit = ReturnType<typeof fakeOctokit>;
