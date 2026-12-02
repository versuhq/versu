import { vi } from 'vitest';

/**
 * The Octokit calls `GitHubClient` makes, recorded; releases get ids 1, 2, ...
 * in creation order, and a fake URL per tag.
 */
export function fakeOctokit() {
  let nextId = 1;
  return {
    rest: {
      repos: {
        createRelease: vi.fn(async ({ tag_name }: { tag_name: string }) => ({
          data: { id: nextId++, html_url: `https://github.test/releases/${tag_name}` },
        })),
      },
    },
  };
}

export type FakeOctokit = ReturnType<typeof fakeOctokit>;
