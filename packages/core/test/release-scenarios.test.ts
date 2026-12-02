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

    it('adds the same build metadata to every changed module, and leaves the others alone', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');
      const sha = git(repo, 'rev-parse', '--short=7', 'HEAD');

      const result = await new Versu({ repoRoot: repo }).release({ adapter: 'manual', addBuildMetadata: true });

      // The root didn't change. Rewriting its version for the metadata alone
      // would make the release commit look like a change to it next time.
      expect(Object.fromEntries(result.changedModules.map((m) => [m.id, m.to]))).toEqual({
        ':lib': `1.1.0+${sha}`,
        ':app': `2.1.0+${sha}`,
      });
      expect(versionOf(repo, ':')).toBe('1.0.0');
      expect(result.createdTags.map((t) => t.tag).sort()).toEqual([`app@2.1.0+${sha}`, `lib@1.1.0+${sha}`]);
    });

    it('marks the release commit with a trailer per released module', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');

      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      expect(git(repo, 'log', '-1', '--format=%(trailers:key=Versu-Release,valueonly)').split('\n')).toEqual([
        'lib 1.1.0',
        'app 2.1.0',
      ]);
    });

    it('does not count its own release commit as a change next time', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');
      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });
      // A fresh checkout has none of the uncommitted release notes
      git(repo, 'clean', '-fdq');

      // The release commit wrote every version into the root's file. Counted
      // as a `chore`, it would bump the untagged root.
      const rerun = await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      expect(rerun.bumped).toBe(false);
      expect(versionOf(repo, ':')).toBe('1.0.0');
    });

    it('leaves its release commits out of the next changelog', async () => {
      commitFile(repo, 'lib/feature.txt', 'feat: add a lib feature');
      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });
      commitFile(repo, 'docs.txt', 'fix: correct the root docs');

      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      const changelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
      expect(changelog).toMatch(/correct the root docs/i);
      expect(changelog).not.toMatch(/update 2 modules/i);
    });

    it('still counts a hand-written chore(release) commit', async () => {
      commitFile(repo, 'release.yml', 'chore(release): update the release workflow');

      const result = await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      expect(result.changedModules.find((m) => m.id === ':')?.to).toBe('1.0.1');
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

  describe('a module without a tag of its own', () => {
    it('links its first release in the root changelog, not compared with another module\'s tag', async () => {
      setupRepo(
        {
          ':': { name: 'demo', path: '.', version: '1.0.0', type: 'root' },
          ':lib': { name: 'lib', path: 'lib', version: '2.3.0' },
          ':new': { name: 'new', path: 'new', version: '0.1.0' },
        },
        { tagNames: ['demo@1.0.0', 'lib@2.3.0'] },
      );
      commitFile(repo, 'new/index.txt', 'feat: add the new module');
      commitFile(repo, 'docs.txt', 'fix: correct the root docs');

      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      const changelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
      expect(changelog).toContain('[0.2.0](https://github.com/acme/demo/releases/tag/new@0.2.0)');
      expect(changelog).not.toContain('compare/lib@2.3.0...new@0.2.0');
    });
  });

  describe('a module released only as pre-releases', () => {
    it('counts its whole history, not commits since another module\'s tag', async () => {
      setupRepo(
        {
          ':': { name: 'demo', path: '.', version: '1.0.0', type: 'root' },
          ':lib': { name: 'lib', path: 'lib', version: '2.3.0' },
          ':kumi': { name: 'kumi', path: 'kumi', version: '1.0.0-rc.0' },
        },
        { tagNames: ['demo@1.0.0', 'lib@2.2.0'] },
      );
      commitFile(repo, 'kumi/a.txt', 'feat: add feature A');
      git(repo, 'tag', '-a', 'kumi@1.0.0-rc.0', '-m', 'kumi@1.0.0-rc.0');
      commitFile(repo, 'lib/x.txt', 'fix: fix lib');
      git(repo, 'tag', '-a', 'lib@2.3.0', '-m', 'lib@2.3.0');
      commitFile(repo, 'kumi/c.txt', 'fix: fix bug C');

      await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

      // Counted from lib@2.3.0, only the fix would be in kumi's changelog.
      const changelog = fs.readFileSync(path.join(repo, 'kumi', 'CHANGELOG.md'), 'utf8');
      expect(changelog).toMatch(/add feature A/i);
      expect(changelog).toMatch(/fix bug C/i);
      expect(versionOf(repo, ':kumi')).toBe('1.0.0');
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
      // No tag, so no version heading or link to one
      expect(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8')).toMatch(/^## \[Unreleased\]/m);
    });

    it('releases a snapshot version without tagging it, when the adapter supports snapshots', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'], supportsSnapshots: true });
      commitFile(repo, 'feature.txt', 'feat: add a feature');

      const result = await new Versu({ repoRoot: repo }).release({ ...NAMING, appendSnapshot: true });

      expect(versionOf(repo, ':')).toBe('1.1.0-SNAPSHOT');
      expect(result.createdTags).toEqual([]);
      expect(tags(repo)).toEqual(['v1.0.0']);
    });

    it('counts up repeated pre-releases, then releases from the last stable tag', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      const rc = { ...NAMING, prereleaseMode: true, prereleaseId: 'rc' };
      const versions: string[] = [];

      const beta = { ...rc, prereleaseId: 'beta' };
      commitFile(repo, 'a.txt', 'feat: add a feature');
      await new Versu({ repoRoot: repo }).release(beta);
      versions.push(versionOf(repo, ':'));
      commitFile(repo, 'b.txt', 'fix: fix a bug');
      await new Versu({ repoRoot: repo }).release(beta);
      versions.push(versionOf(repo, ':'));
      await new Versu({ repoRoot: repo }).release({ ...rc, bumpUnchanged: true });
      versions.push(versionOf(repo, ':'));
      await new Versu({ repoRoot: repo }).release(NAMING);
      versions.push(versionOf(repo, ':'));

      // Every run analyzes all commits since v1.0.0 (a minor change), which
      // the first pre-release already carries.
      expect(versions).toEqual(['1.1.0-beta.0', '1.1.0-beta.1', '1.1.0-rc.0', '1.1.0']);
      expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0']);
    });

    it('moves the pre-release to a higher version when a later change needs one', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      const rc = { ...NAMING, prereleaseMode: true, prereleaseId: 'rc' };

      commitFile(repo, 'a.txt', 'feat: add a feature');
      await new Versu({ repoRoot: repo }).release(rc);
      commitFile(repo, 'b.txt', 'feat!: break the API');
      await new Versu({ repoRoot: repo }).release(rc);

      expect(versionOf(repo, ':')).toBe('2.0.0-rc.0');
    });

    it('refuses to go back to an earlier pre-release identifier', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      const rc = { ...NAMING, prereleaseMode: true, prereleaseId: 'rc' };

      commitFile(repo, 'a.txt', 'feat: add a feature');
      await new Versu({ repoRoot: repo }).release(rc);
      commitFile(repo, 'b.txt', 'fix: fix a bug');

      await expect(new Versu({ repoRoot: repo }).release({ ...rc, prereleaseId: 'beta' })).rejects.toThrow(
        /Bumping 1\.1\.0-rc\.0 would give 1\.1\.0-beta\.0, a lower version/,
      );
      expect(versionOf(repo, ':')).toBe('1.1.0-rc.0');
    });

    it('refuses snapshots with build metadata, when the adapter supports snapshots', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'], supportsSnapshots: true });
      commitFile(repo, 'feature.txt', 'feat: add a feature');

      await expect(
        new Versu({ repoRoot: repo }).release({ ...NAMING, appendSnapshot: true, addBuildMetadata: true }),
      ).rejects.toThrow(/append-snapshot and add-build-metadata can't be combined/);
      expect(versionOf(repo, ':')).toBe('1.0.0');
    });

    it('adds the short SHA of the commit it builds from as build metadata', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      commitFile(repo, 'feature.txt', 'feat: add a feature');
      const sha = git(repo, 'rev-parse', '--short=7', 'HEAD');

      const stable = await new Versu({ repoRoot: repo }).release({ ...NAMING, addBuildMetadata: true });
      expect(stable.changedModules[0]?.to).toBe(`1.1.0+${sha}`);
    });

    it('releases nothing when only the build metadata would change', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      commitFile(repo, 'feature.txt', 'feat: add a feature');
      await new Versu({ repoRoot: repo }).release({ ...NAMING, addBuildMetadata: true });
      // A fresh checkout has none of the uncommitted release notes
      git(repo, 'clean', '-fdq');
      const head = git(repo, 'rev-parse', 'HEAD');
      const tagsBefore = tags(repo);

      const rerun = await new Versu({ repoRoot: repo }).release({ ...NAMING, addBuildMetadata: true });

      expect(rerun.bumped).toBe(false);
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
      expect(tags(repo)).toEqual(tagsBefore);
    });

    it('adds build metadata to a pre-release version too', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
      commitFile(repo, 'feature.txt', 'feat: add a feature');
      const sha = git(repo, 'rev-parse', '--short=7', 'HEAD');

      const result = await new Versu({ repoRoot: repo }).release({
        ...NAMING,
        prereleaseMode: true,
        prereleaseId: 'rc',
        addBuildMetadata: true,
      });
      expect(result.changedModules[0]?.to).toBe(`1.1.0-rc.0+${sha}`);
    });

    it('allows build metadata with append-snapshot when the adapter has no snapshots', async () => {
      setupRepo(SINGLE, { tagNames: ['v1.0.0'], supportsSnapshots: false });
      commitFile(repo, 'feature.txt', 'feat: add a feature');
      const sha = git(repo, 'rev-parse', '--short=7', 'HEAD');

      const result = await new Versu({ repoRoot: repo }).release({ ...NAMING, appendSnapshot: true, addBuildMetadata: true });

      expect(result.changedModules[0]?.to).toBe(`1.1.0+${sha}`);
    });

    describe('with tagPrereleases', () => {
      const RC = { ...NAMING, prereleaseMode: true, prereleaseId: 'rc', tagPrereleases: true };

      it('tags each pre-release', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'] });

        commitFile(repo, 'a.txt', 'feat: add a feature');
        const first = await new Versu({ repoRoot: repo }).release(RC);
        commitFile(repo, 'b.txt', 'fix: fix a bug');
        const second = await new Versu({ repoRoot: repo }).release(RC);

        expect(first.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0-rc.0' }]);
        expect(second.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0-rc.1' }]);
        expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0-rc.0', 'v1.1.0-rc.1']);
      });

      it('gives a tagged pre-release its version heading and a link to its tag', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
        commitFile(repo, 'a.txt', 'feat: add a feature');

        await new Versu({ repoRoot: repo }).release(RC);

        const link = 'https://github.com/acme/demo/compare/v1.0.0...v1.1.0-rc.0';
        expect(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8')).toContain(`## [1.1.0-rc.0](${link})`);
        expect(fs.readFileSync(path.join(repo, 'RELEASE.md'), 'utf8')).toContain(link);
      });

      it('lists only what\'s new since the previous tagged pre-release, and everything in the stable release', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
        // A fresh checkout has none of the uncommitted release notes
        const release = async (options: typeof NAMING | typeof RC) => {
          await new Versu({ repoRoot: repo }).release(options);
          const notes = fs.readFileSync(path.join(repo, 'RELEASE.md'), 'utf8');
          git(repo, 'clean', '-fdq');
          return notes;
        };
        /** The changelog entry for a version, up to the next entry. */
        const entry = (version: string) => {
          const changelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
          return changelog.split('\n## ').find((section) => section.startsWith(`[${version}]`)) ?? '';
        };
        const link = (from: string, to: string) => `https://github.com/acme/demo/compare/${from}...${to}`;

        commitFile(repo, 'a.txt', 'feat: add feature A');
        await release(RC);
        commitFile(repo, 'c.txt', 'fix: fix bug C');
        const rc1Notes = await release(RC);
        const stableNotes = await release(NAMING);

        expect(entry('1.1.0-rc.0')).toMatch(/feature A/i);
        expect(entry('1.1.0-rc.1')).toContain(`(${link('v1.1.0-rc.0', 'v1.1.0-rc.1')})`);
        expect(entry('1.1.0-rc.1')).toMatch(/bug C/i);
        expect(entry('1.1.0-rc.1')).not.toMatch(/feature A/i);
        expect(rc1Notes).toContain('`1.1.0-rc.0...1.1.0-rc.1`');
        expect(rc1Notes).not.toMatch(/feature A/i);

        expect(entry('1.1.0')).toContain(`(${link('v1.0.0', 'v1.1.0')})`);
        expect(entry('1.1.0')).toMatch(/feature A/i);
        expect(entry('1.1.0')).toMatch(/bug C/i);
        expect(stableNotes).toContain('`1.0.0...1.1.0`');
      });

      it('creates no new pre-release when nothing changed since the tagged one', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
        const BETA = { ...RC, prereleaseId: 'beta' };
        // Each run leaves its uncommitted release notes behind, which a fresh
        // checkout wouldn't have
        const release = async (options: typeof RC) => {
          fs.rmSync(path.join(repo, 'RELEASE.md'), { force: true });
          return new Versu({ repoRoot: repo }).release(options);
        };
        commitFile(repo, 'a.txt', 'feat: add a feature');
        await release(BETA);

        const rerun = await release(BETA);
        expect(rerun.bumped).toBe(false);
        expect(rerun.createdTags).toEqual([]);
        expect(versionOf(repo, ':')).toBe('1.1.0-beta.0');

        // Asked for explicitly, or with another identifier, it still bumps
        await release({ ...BETA, bumpUnchanged: true });
        expect(versionOf(repo, ':')).toBe('1.1.0-beta.1');
        await release(RC);
        expect(versionOf(repo, ':')).toBe('1.1.0-rc.0');
        expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0-beta.0', 'v1.1.0-beta.1', 'v1.1.0-rc.0']);
      });

      it('leaves an unchanged tagged pre-release alone while other modules release', async () => {
        setupRepo(
          {
            ':': { name: 'demo', path: '.', version: '1.0.0', type: 'root' },
            ':a': { name: 'a', path: 'a', version: '1.0.0' },
            ':b': { name: 'b', path: 'b', version: '1.0.0' },
          },
          { tagNames: ['demo@1.0.0', 'a@1.0.0', 'b@1.0.0'] },
        );
        const options = { adapter: 'manual', prereleaseMode: true, prereleaseId: 'rc', tagPrereleases: true, addBuildMetadata: true };
        // A fresh checkout has none of the uncommitted release notes, which
        // the next commit would otherwise count as changes to a
        const release = async () => {
          await new Versu({ repoRoot: repo }).release(options);
          git(repo, 'clean', '-fdq');
        };

        commitFile(repo, 'a/x.txt', 'feat: add a feature to a');
        await release();
        const aVersion = versionOf(repo, ':a');
        commitFile(repo, 'b/y.txt', 'feat: add a feature to b');
        await release();
        commitFile(repo, 'b/z.txt', 'fix: fix b');
        await release();

        // a never changed after its first pre-release, build metadata included
        expect(aVersion).toMatch(/^1\.1\.0-rc\.0\+/);
        expect(versionOf(repo, ':a')).toBe(aVersion);
        expect(tags(repo).filter((tag) => tag.startsWith('a@'))).toEqual([
          'a@1.0.0',
          expect.stringMatching(/^a@1\.1\.0-rc\.0\+/),
        ]);
        expect(tags(repo).filter((tag) => tag.startsWith('b@'))).toEqual([
          'b@1.0.0',
          expect.stringMatching(/^b@1\.1\.0-rc\.0\+/),
          expect.stringMatching(/^b@1\.1\.0-rc\.1\+/),
        ]);
      });

      it('creates no new pre-release when only the build metadata would change', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'] });
        const withMetadata = { ...RC, addBuildMetadata: true };
        commitFile(repo, 'a.txt', 'feat: add a feature');
        const first = await new Versu({ repoRoot: repo }).release(withMetadata);
        fs.rmSync(path.join(repo, 'RELEASE.md'), { force: true });

        const rerun = await new Versu({ repoRoot: repo }).release(withMetadata);

        expect(first.createdTags).toHaveLength(1);
        expect(rerun.createdTags).toEqual([]);
        expect(tags(repo)).toEqual(['v1.0.0', first.createdTags[0]!.tag]);
      });

      it('keeps the last stable tag as the baseline, not a pre-release tag', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'] });

        commitFile(repo, 'a.txt', 'feat: add a feature');
        await new Versu({ repoRoot: repo }).release(RC);
        commitFile(repo, 'b.txt', 'feat: add another feature');
        await new Versu({ repoRoot: repo }).release(NAMING);
        expect(versionOf(repo, ':')).toBe('1.1.0');

        // git sorts v1.1.0-rc.0 after v1.1.0. Measured from it, the second
        // feature would make this a minor release (1.2.0).
        commitFile(repo, 'c.txt', 'fix: fix a bug');
        await new Versu({ repoRoot: repo }).release(NAMING);

        expect(versionOf(repo, ':')).toBe('1.1.1');
        expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0', 'v1.1.0-rc.0', 'v1.1.1']);
      });

      it('never tags a snapshot version', async () => {
        setupRepo(SINGLE, { tagNames: ['v1.0.0'], supportsSnapshots: true });
        commitFile(repo, 'feature.txt', 'feat: add a feature');

        const result = await new Versu({ repoRoot: repo }).release({ ...NAMING, appendSnapshot: true, tagPrereleases: true });

        expect(versionOf(repo, ':')).toBe('1.1.0-SNAPSHOT');
        expect(result.createdTags).toEqual([]);
      });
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
