import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findVersionTag, getCommitsInRange } from '../src/git/index.js';

describe('getCommitsInRange', () => {
  let repo: string;

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-range-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q');
    const commit = (...message: string[]) =>
      git(
        '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
        'commit', '-q', '--allow-empty', ...message.flatMap((paragraph) => ['-m', paragraph]),
      );
    commit('feat: first');
    commit('chore(release): update 2 modules', 'Versu-Release: lib 1.1.0\nVersu-Release: app 2.1.0');
    commit('chore(release): update the release workflow');
    // A squash-merged branch: the release commit's trailer ends up last
    commit('feat: add search (#42)', '* feat: add search', '* chore(release): demo 1.1.0-alpha.0', 'Versu-Release: demo 1.1.0-alpha.0');
    for (const tag of ['core@1.1.0-rc.0+abc1234', 'core@1.1.0-rc.1', 'core@1.1.0-rc.10']) {
      git('-c', 'tag.gpgsign=false', 'tag', tag);
    }
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('leaves out Versu\'s release commits, the ones with its trailer and a release subject', async () => {
    const commits = await getCommitsInRange('', '.', { cwd: repo });

    expect(commits.map((commit) => commit.header)).toEqual([
      // Has the trailer, but it's no release commit
      'feat: add search (#42)',
      'chore(release): update the release workflow',
      'feat: first',
    ]);
  });

  it('returns no commits when git fails, by default', async () => {
    expect(await getCommitsInRange('missing-tag..HEAD', '.', { cwd: repo })).toEqual([]);
  });

  it('finds the tag of a version, with or without build metadata', async () => {
    expect(await findVersionTag('core@1.1.0-rc.0', { cwd: repo })).toBe('core@1.1.0-rc.0+abc1234');
    expect(await findVersionTag('core@1.1.0-rc.1', { cwd: repo })).toBe('core@1.1.0-rc.1');
    expect(await findVersionTag('core@1.1.0-rc.2', { cwd: repo })).toBeNull();
  });

  it('matches the version exactly, not as a prefix', async () => {
    expect(await findVersionTag('core@1.1.0-rc.', { cwd: repo })).toBeNull();
  });

  it('throws when git fails, in strict mode', async () => {
    await expect(getCommitsInRange('missing-tag..HEAD', '.', { cwd: repo }, [], true)).rejects.toThrow(
      /Failed to get git commits in range missing-tag\.\.HEAD/,
    );
  });
});
