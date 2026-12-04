import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hasChangesToCommit, isWorkingDirectoryClean } from '../src/git/index.js';

describe('working tree checks in a project below the top of the repository', () => {
  let repo: string;
  let api: string;

  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), content);
  };

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-tree-'));
    api = path.join(repo, 'api');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q');
    write('api/App.kt', 'app\n');
    write('web/page.html', 'page\n');
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'chore: init');
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('ignores changes of other directories, tracked or not', async () => {
    write('web/page.html', 'changed\n');
    write('web/build/out.js', 'built\n');

    expect(await isWorkingDirectoryClean({ cwd: api })).toBe(true);
    expect(await hasChangesToCommit({ cwd: api })).toBe(false);
  });

  it('sees changes of the project directory', async () => {
    write('api/App.kt', 'changed\n');

    expect(await isWorkingDirectoryClean({ cwd: api })).toBe(false);
    expect(await hasChangesToCommit({ cwd: api })).toBe(true);
  });

  it('sees untracked files of the project directory', async () => {
    write('api/src/New.kt', 'new\n');

    expect(await isWorkingDirectoryClean({ cwd: api })).toBe(false);
    expect(await hasChangesToCommit({ cwd: api })).toBe(true);
  });

  it('sees every directory for a project at the top of the repository', async () => {
    write('web/page.html', 'changed\n');

    expect(await isWorkingDirectoryClean({ cwd: repo })).toBe(false);
    expect(await hasChangesToCommit({ cwd: repo })).toBe(true);
  });
});
