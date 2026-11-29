import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Versu } from '../src/services/versu.js';
import { DefaultPluginLoader } from '../src/plugins/plugin-loader.js';

/**
 * Whole releases through `Versu.release()` for setups the two-stage tests
 * don't cover: several modules with a dependency cascade, pre-release
 * versions and snapshot versions.
 */

const REMOTE_URL = 'https://github.com/acme/demo.git';

type ModuleSpec = { name: string; path: string; version: string; type?: 'root' | 'module'; affects?: string[] };

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** Writes the manual adapter's project information for the given modules. */
function writeModules(repo: string, modules: Record<string, ModuleSpec>, supportsSnapshots = false): void {
  const data = Object.fromEntries(
    Object.entries(modules).map(([id, m]) => [
      id,
      {
        name: m.name,
        path: m.path,
        affectedModules: m.affects ?? [],
        version: m.version,
        type: m.type ?? 'module',
        declaredVersion: true,
      },
    ]),
  );
  fs.mkdirSync(path.join(repo, '.versu'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, '.versu', 'project-information.json'),
    JSON.stringify({ data, capabilities: { supportsSnapshots } }, null, 2),
  );
}

function versionOf(repo: string, id: string): string {
  return JSON.parse(fs.readFileSync(path.join(repo, '.versu', 'project-information.json'), 'utf8')).data[id].version;
}

function commitFile(repo: string, file: string, message: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), `${message}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', message);
}

function tags(repo: string): string[] {
  return git(repo, 'tag', '--list').split('\n').filter(Boolean).sort();
}

describe('release scenarios', () => {
  let tmp: string;
  let repo: string;

  /** Creates a repo with the given modules, each already tagged at its version. */
  function setupRepo(modules: Record<string, ModuleSpec>, { tagNames, supportsSnapshots = false }: { tagNames: string[]; supportsSnapshots?: boolean }): void {
    const remote = path.join(tmp, 'remote.git');
    git(tmp, 'init', '--bare', '-b', 'main', remote);
    git(tmp, 'init', '-b', 'main', repo);
    for (const [key, value] of [
      ['user.name', 'Test'],
      ['user.email', 'test@example.com'],
      ['commit.gpgsign', 'false'],
      ['tag.gpgsign', 'false'],
    ]) {
      git(repo, 'config', key!, value!);
    }
    git(repo, 'remote', 'add', 'origin', REMOTE_URL);
    git(repo, 'config', `url.${remote}.pushInsteadOf`, REMOTE_URL);

    writeModules(repo, modules, supportsSnapshots);
    for (const m of Object.values(modules)) {
      if (m.path !== '.') commitFileQuiet(path.join(m.path, '.gitkeep'));
    }
    fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'chore: initial commit');
    for (const tag of tagNames) git(repo, 'tag', '-a', tag, '-m', tag);
    git(repo, 'push', '-u', 'origin', 'main', '--follow-tags');
  }

  function commitFileQuiet(file: string): void {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), '');
  }

  beforeEach(() => {
    // Each Versu creates its own plugin loader; skip discovering installed plugins.
    vi.spyOn(DefaultPluginLoader.prototype, 'loadByName').mockResolvedValue();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-scenarios-'));
    repo = path.join(tmp, 'work');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('several modules', () => {
    const MODULES: Record<string, ModuleSpec> = {
      ':': { name: 'demo', path: '.', version: '1.0.0', type: 'root' },
      ':lib': { name: 'lib', path: 'lib', version: '1.0.0', affects: [':app'] },
      ':app': { name: 'app', path: 'app', version: '2.0.0' },
    };

    beforeEach(() => {
      setupRepo(MODULES, { tagNames: ['demo@1.0.0', 'lib@1.0.0', 'app@2.0.0'] });
    });

    it('bumps the changed module and cascades to the modules depending on it', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');

      const result = await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      expect(Object.fromEntries(result.changedModules.map((m) => [m.id, `${m.from} -> ${m.to}`]))).toEqual({
        ':lib': '1.0.0 -> 1.1.0',
        ':app': '2.0.0 -> 2.1.0',
      });
      expect(versionOf(repo, ':')).toBe('1.0.0');
      expect(result.createdTags.map((t) => t.tag).sort()).toEqual(['app@2.1.0', 'lib@1.1.0']);
      expect(tags(repo)).toEqual(['app@2.0.0', 'app@2.1.0', 'demo@1.0.0', 'lib@1.0.0', 'lib@1.1.0']);
    });

    it('writes changelogs only for modules with commits of their own', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');

      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      expect(git(repo, 'log', '-1', '--format=%s')).toBe('chore(release): update 2 modules');
      const committed = git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n');
      expect(committed).toContain('lib/CHANGELOG.md');
      expect(fs.readFileSync(path.join(repo, 'lib', 'CHANGELOG.md'), 'utf8')).toMatch(/add a lib feature/i);
      // app was only bumped by the cascade and the root didn't change: no changelog for either.
      expect(fs.existsSync(path.join(repo, 'app', 'CHANGELOG.md'))).toBe(false);
      expect(fs.existsSync(path.join(repo, 'CHANGELOG.md'))).toBe(false);
    });

    it('writes the root changelog when the root module changes too', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');
      commitFile(repo, 'docs.txt', 'fix: correct the root docs');

      const result = await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      expect(result.changedModules.find((m) => m.id === ':')?.to).toBe('1.0.1');
      expect(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8')).toMatch(/correct the root docs/i);
      expect(git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(
        expect.arrayContaining(['CHANGELOG.md', 'lib/CHANGELOG.md']),
      );
      expect(result.createdTags.map((t) => t.tag).sort()).toEqual(['app@2.1.0', 'demo@1.0.1', 'lib@1.1.0']);
    });

    it('refuses to strip module names from tags', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');

      await expect(
        new Versu({ repoRoot: repo }).release({ adapter: 'manual', stripModulePrefix: true }),
      ).rejects.toThrow(/Cannot strip module prefix when multiple modules/);
    });
  });

  describe('temporary versions', () => {
    const SINGLE: Record<string, ModuleSpec> = {
      ':': { name: 'demo', path: '.', version: '1.0.0', type: 'root' },
    };
    const NAMING = { adapter: 'manual', stripModulePrefix: true, tagVersionPrefix: 'v' } as const;

    it('releases a pre-release version without tagging it', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      commitFile(repo, 'feature.txt', 'feat: add a feature');

      const result = await new Versu({ repoRoot: repo }).release({
        ...NAMING,
        prereleaseMode: true,
        prereleaseId: 'beta',
      });

      expect(versionOf(repo, ':')).toBe('1.1.0-beta.0');
      expect(git(repo, 'log', '-1', '--format=%s')).toBe('chore(release): demo 1.1.0-beta.0');
      expect(result.createdTags).toEqual([]);
      expect(tags(repo)).toEqual(['v1.0.0']);
    });

    it('releases a snapshot version without tagging it, when the adapter supports snapshots', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'], supportsSnapshots: true });
      commitFile(repo, 'feature.txt', 'feat: add a feature');

      const result = await new Versu({ repoRoot: repo }).release({ ...NAMING, appendSnapshot: true });

      expect(versionOf(repo, ':')).toBe('1.1.0-SNAPSHOT');
      expect(result.createdTags).toEqual([]);
      expect(tags(repo)).toEqual(['v1.0.0']);
    });

    it('tags a normal release when snapshots were asked for but the adapter has none', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'], supportsSnapshots: false });
      commitFile(repo, 'feature.txt', 'feat: add a feature');

      const result = await new Versu({ repoRoot: repo }).release({ ...NAMING, appendSnapshot: true });

      // No -SNAPSHOT suffix was applied, so this is a release and gets its tag.
      expect(versionOf(repo, ':')).toBe('1.1.0');
      expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
      expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0']);
    });
  });
});
