import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Versu, runReleaseStage } from '../src/services/versu.js';
import {
  FinalizeOptions,
  PrepareOptions,
  ReleaseOptions,
  ResumeOptions,
} from '../src/services/release-options.js';
import { DefaultPluginLoader } from '../src/plugins/plugin-loader.js';

/**
 * End-to-end tests for the prepare/finalize split, run against throwaway git
 * repositories (with a local bare remote) using the built-in manual adapter.
 */

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

const REMOTE_URL = 'https://github.com/acme/demo.git';

const PROJECT_INFO = path.join('.versu', 'project-information.json');

function writeVersion(repo: string, version: string): void {
  const info = {
    data: {
      ':': {
        name: 'demo',
        path: '.',
        affectedModules: [],
        version,
        type: 'root',
        declaredVersion: true,
      },
    },
    capabilities: { supportsSnapshots: false },
  };
  fs.writeFileSync(path.join(repo, PROJECT_INFO), JSON.stringify(info, null, 2));
}

function readVersion(repo: string): string {
  const info = JSON.parse(fs.readFileSync(path.join(repo, PROJECT_INFO), 'utf8'));
  return info.data[':'].version;
}

/** Test repo conventions: the manual adapter and tags like `v1.1.0`. */
const NAMING = { adapter: 'manual', stripModulePrefix: true, tagVersionPrefix: 'v' } as const;
const GIT = { sequentialTagPush: true } as const;

function prepare(repoRoot: string, options: PrepareOptions = {}) {
  return new Versu({ repoRoot }).prepare({ ...NAMING, ...options });
}

function release(repoRoot: string, options: ReleaseOptions = {}) {
  return new Versu({ repoRoot }).release({ ...NAMING, ...GIT, ...options });
}

/** Second stage in a separate process: a fresh runner resumes from the state file. */
async function resumeAndFinalize(repoRoot: string, finalize: FinalizeOptions = {}, resume: ResumeOptions = {}) {
  const prepared = await new Versu({ repoRoot }).resume(resume);
  return prepared.finalize({ ...GIT, ...finalize });
}

function tags(repo: string): string[] {
  return git(repo, 'tag', '--list').split('\n').filter(Boolean);
}

function remoteTags(repo: string): string[] {
  return git(repo, 'ls-remote', '--tags', path.join(repo, '..', 'remote.git'))
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('refs/tags/')[1]!)
    .filter((tag) => !tag.endsWith('^{}'));
}

function defaultStatePath(repo: string): string {
  return path.join(repo, '.git', 'versu', 'release-state.json');
}

describe('two-stage release (prepare / finalize)', () => {
  let tmp: string;
  let repo: string;

  /** Creates a repo released at v1.0.0, optionally with a feat commit on top. */
  function setupRepo({ withFeature = true } = {}): void {
    const remote = path.join(tmp, 'remote.git');
    git(tmp, 'init', '--bare', '-b', 'main', remote);
    git(tmp, 'init', '-b', 'main', repo);
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'commit.gpgsign', 'false');
    git(repo, 'config', 'tag.gpgsign', 'false');
    // Changelogs and provider detection need a hosted-looking URL; pushes are
    // redirected to the local bare repository.
    git(repo, 'remote', 'add', 'origin', REMOTE_URL);
    git(repo, 'config', `url.${remote}.pushInsteadOf`, REMOTE_URL);

    fs.mkdirSync(path.join(repo, '.versu'));
    writeVersion(repo, '1.0.0');
    fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'chore: initial commit');
    git(repo, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
    git(repo, 'push', '-u', 'origin', 'main', '--follow-tags');

    if (withFeature) {
      fs.writeFileSync(path.join(repo, 'feature.txt'), 'feature\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-m', 'feat: add feature');
      git(repo, 'push');
    }
  }

  beforeEach(() => {
    // Each Versu creates its own plugin loader; skip discovering installed plugins.
    vi.spyOn(DefaultPluginLoader.prototype, 'loadByName').mockResolvedValue();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-two-stage-'));
    repo = path.join(tmp, 'work');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('prepare writes versions and state but makes no commit or tag', async () => {
    setupRepo();
    const headBefore = git(repo, 'rev-parse', 'HEAD');

    const result = await prepare(repo);

    expect(result.bumped).toBe(true);
    expect(result.finalized).toBe(false);
    expect(result.changedModules.map((m) => [m.id, m.from, m.to])).toEqual([[':', '1.0.0', '1.1.0']]);
    expect(readVersion(repo)).toBe('1.1.0');
    expect(fs.existsSync(path.join(repo, 'CHANGELOG.md'))).toBe(true);

    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(tags(repo)).toEqual(['v1.0.0']);

    expect(result.stateFile).toBe(fs.realpathSync(defaultStatePath(repo)));
    expect(result.state.headSha).toBe(headBefore);
    expect(result.state.adapter).toBe('manual');
    expect(result.state.settings).toEqual({ releaseNotesFilename: 'RELEASE.md' });
    // The tag name is fixed now, so finalize tags exactly what the changelog links to.
    expect(result.state.changedModules[0]?.tagName).toBe('v1.1.0');
  });

  it('finalize commits changes made after prepare and tags that commit', async () => {
    setupRepo();

    await prepare(repo);

    // A step between the stages, e.g. code generation from the new version.
    fs.writeFileSync(path.join(repo, 'generated-version.txt'), `${readVersion(repo)}\n`);

    const result = await resumeAndFinalize(repo);

    expect(result.bumped).toBe(true);
    expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);

    expect(git(repo, 'log', '-1', '--format=%s')).toBe('chore(release): demo 1.1.0');
    const committed = git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n');
    expect(committed).toEqual(
      expect.arrayContaining(['generated-version.txt', '.versu/project-information.json', 'CHANGELOG.md']),
    );
    expect(committed).not.toContain('RELEASE.md');

    expect(git(repo, 'rev-list', '-n', '1', 'v1.1.0')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(remoteTags(repo)).toContain('v1.1.0');
    expect(git(repo, 'rev-parse', 'origin/main')).toBe(git(repo, 'rev-parse', 'HEAD'));

    expect(fs.existsSync(defaultStatePath(repo))).toBe(false);
  });

  it('finalizes in the same process from memory, without reading the state file', async () => {
    setupRepo();

    const prepared = await prepare(repo);
    fs.rmSync(prepared.stateFile!);
    fs.writeFileSync(path.join(repo, 'generated-version.txt'), '1.1.0\n');

    const result = await prepared.finalize();

    expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toContain('generated-version.txt');
    expect(prepared.finalized).toBe(true);
  });

  it('resume fails when there is no release state', async () => {
    setupRepo();

    await expect(new Versu({ repoRoot: repo }).resume()).rejects.toThrow(/No release state found/);
  });

  it('finalize fails when HEAD moved since prepare', async () => {
    setupRepo();
    await prepare(repo);
    git(repo, 'commit', '--allow-empty', '-m', 'chore: unrelated commit');

    await expect(resumeAndFinalize(repo)).rejects.toThrow(
      /HEAD moved since prepare/,
    );
    expect(tags(repo)).toEqual(['v1.0.0']);
  });

  it('finalize fails when a version on disk no longer matches the plan', async () => {
    setupRepo();
    await prepare(repo);
    const headAfterPrepare = git(repo, 'rev-parse', 'HEAD');

    writeVersion(repo, '1.1.1');

    await expect(resumeAndFinalize(repo)).rejects.toThrow(
      /Versions on disk no longer match the prepared release \(:: expected 1\.1\.0, found 1\.1\.1\)/,
    );
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headAfterPrepare);
    expect(tags(repo)).toEqual(['v1.0.0']);
    // State is kept so the release can be finalized after reverting the change.
    expect(fs.existsSync(defaultStatePath(repo))).toBe(true);
  });

  it('resume and finalize never detect the provider (only changelogs need it)', async () => {
    setupRepo();
    await prepare(repo);

    // A plain path: pushes still work, but provider detection cannot parse it.
    git(repo, 'remote', 'set-url', 'origin', path.join(tmp, 'remote.git'));

    const result = await resumeAndFinalize(repo);

    expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
    expect(remoteTags(repo)).toContain('v1.1.0');
  });

  it('resume and finalize take tag naming from the state', async () => {
    setupRepo();
    await prepare(repo, { tagVersionPrefix: 'v' });

    // Neither stage accepts naming options; the state carries them.
    const result = await resumeAndFinalize(repo);

    expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
    expect(tags(repo)).toContain('v1.1.0');
  });

  it('finalize uses its own git options', async () => {
    setupRepo();
    await prepare(repo);
    const headAfterPrepare = git(repo, 'rev-parse', 'HEAD');

    const result = await resumeAndFinalize(repo, { pushChanges: false });

    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headAfterPrepare);
    expect(tags(repo)).toEqual(['v1.0.0']);
    // No tags exist, so none are reported as created.
    expect(result.createdTags).toEqual([]);
  });

  it('a run with nothing to release makes finalize a no-op', async () => {
    setupRepo({ withFeature: false });
    const headBefore = git(repo, 'rev-parse', 'HEAD');

    const prepared = await prepare(repo);
    expect(prepared.bumped).toBe(false);
    expect(fs.existsSync(defaultStatePath(repo))).toBe(true);

    const result = await resumeAndFinalize(repo);

    expect(result.bumped).toBe(false);
    expect(result.createdTags).toEqual([]);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(fs.existsSync(defaultStatePath(repo))).toBe(false);
  });

  it('dry-run prepare writes nothing, and dry-run finalize then has nothing to do', async () => {
    setupRepo();

    const prepared = await prepare(repo, { dryRun: true });

    expect(prepared.bumped).toBe(true);
    expect(prepared.stateFile).toBeNull();
    expect(readVersion(repo)).toBe('1.0.0');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(fs.existsSync(defaultStatePath(repo))).toBe(false);

    const result = await resumeAndFinalize(repo, { dryRun: true }, { dryRun: true });
    expect(result.bumped).toBe(false);
  });

  it('a dry-run prepare finalizes in-process as a dry run', async () => {
    setupRepo();
    const headBefore = git(repo, 'rev-parse', 'HEAD');

    const prepared = await prepare(repo, { dryRun: true });
    const result = await prepared.finalize();

    expect(result.bumped).toBe(true);
    // Nothing was tagged; the planned tag is still on the changed module.
    expect(result.createdTags).toEqual([]);
    expect(result.changedModules[0]!.tagName).toBe('v1.1.0');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(tags(repo)).toEqual(['v1.0.0']);
  });

  it('prepare refuses a dirty working tree', async () => {
    setupRepo();
    fs.writeFileSync(path.join(repo, 'uncommitted.txt'), 'x\n');

    await expect(prepare(repo)).rejects.toThrow(
      /Working directory is not clean/,
    );
  });

  it('keeps an in-tree state file out of the release commit', async () => {
    setupRepo();
    const stateFile = 'versu-release-state.json';

    await prepare(repo, { stateFile });
    expect(fs.existsSync(path.join(repo, stateFile))).toBe(true);

    await resumeAndFinalize(repo, {}, { stateFile });

    const committed = git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n');
    expect(committed).not.toContain(stateFile);
    expect(fs.existsSync(path.join(repo, stateFile))).toBe(false);
  });

  it('release() rejects a bad finalize option before writing any files', async () => {
    setupRepo();

    await expect(release(repo, { createTags: 'yes' as never })).rejects.toThrow(/Invalid release options/);
    expect(readVersion(repo)).toBe('1.0.0');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('releases with core defaults when only the adapter is given', async () => {
    setupRepo();

    const result = await new Versu({ repoRoot: repo }).release({ adapter: 'manual' });

    // Defaults: no tag prefix, module name kept, changelog committed, release notes not.
    expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'demo@1.1.0' }]);
    const committed = git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n');
    expect(committed).toContain('CHANGELOG.md');
    expect(committed).not.toContain('RELEASE.md');
    expect(fs.existsSync(path.join(repo, 'RELEASE.md'))).toBe(true);
  });

  describe('state machine', () => {
    it('a prepared release can be finalized only once', async () => {
      setupRepo();
      const prepared = await prepare(repo);

      await prepared.finalize();

      await expect(prepared.finalize()).rejects.toThrow(/already finalized/);
      expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0']);
    });

    it('a failed finalize leaves the release prepared, so it can be retried', async () => {
      setupRepo();
      const prepared = await prepare(repo);
      writeVersion(repo, '1.1.1');

      await expect(prepared.finalize()).rejects.toThrow(/Versions on disk no longer match/);
      expect(prepared.finalized).toBe(false);

      writeVersion(repo, '1.1.0');
      const result = await prepared.finalize();

      expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
      expect(prepared.finalized).toBe(true);
    });

    it('one Versu instance can run consecutive releases', async () => {
      setupRepo();
      const versu = new Versu({ repoRoot: repo });

      const prepared = await versu.prepare(NAMING);
      await prepared.finalize(GIT);

      fs.writeFileSync(path.join(repo, 'fix.txt'), 'fix\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-m', 'fix: a fix');

      const result = await versu.release({ ...NAMING, ...GIT });

      expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.1' }]);
      expect(tags(repo)).toEqual(['v1.0.0', 'v1.1.0', 'v1.1.1']);
    });

    it('a dry-run prepared release cannot be finalized for real', async () => {
      setupRepo();
      const prepared = await prepare(repo, { dryRun: true });

      await expect(prepared.finalize({ dryRun: false })).rejects.toThrow(/prepared in dry-run mode/);
      expect(prepared.finalized).toBe(false);
    });

    it('finalize in dry-run changes nothing and keeps the state', async () => {
      setupRepo();
      const prepared = await prepare(repo);
      const headAfterPrepare = git(repo, 'rev-parse', 'HEAD');

      const result = await prepared.finalize({ dryRun: true });

      expect(result.createdTags).toEqual([]);
      expect(result.changedModules[0]!.tagName).toBe('v1.1.0');
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(headAfterPrepare);
      expect(tags(repo)).toEqual(['v1.0.0']);
      expect(fs.existsSync(defaultStatePath(repo))).toBe(true);
    });

    it('release() keeps the state in memory and never writes the state file', async () => {
      setupRepo();
      // Record, at release-commit time, whether a state file exists.
      const hooksDir = path.join(repo, '.git', 'hooks');
      const marker = path.join(tmp, 'state-file-seen');
      fs.mkdirSync(hooksDir, { recursive: true });
      fs.writeFileSync(
        path.join(hooksDir, 'pre-commit'),
        `#!/bin/sh\nif [ -e .git/versu/release-state.json ]; then echo yes > "${marker}"; else echo no > "${marker}"; fi\n`,
        { mode: 0o755 },
      );
      git(repo, 'config', 'core.hooksPath', hooksDir);

      const result = await release(repo);

      expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
      expect(fs.readFileSync(marker, 'utf8').trim()).toBe('no');
    });
  });

  describe('runReleaseStage (CLI and action modes)', () => {
    it('maps prepare, then finalize, onto Versu.prepare and Versu.resume', async () => {
      setupRepo();

      const prepared = await runReleaseStage({ mode: 'prepare', repoRoot: repo, ...NAMING });
      expect(prepared.result.bumped).toBe(true);
      expect(prepared.result.createdTags).toEqual([]);
      expect(prepared.stateFile).toBe(fs.realpathSync(defaultStatePath(repo)));

      const finalized = await runReleaseStage({ mode: 'finalize', repoRoot: repo, ...GIT });
      expect(finalized.result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
      expect(finalized.stateFile).toBeNull();
    });

    it('maps full onto Versu.release', async () => {
      setupRepo();

      const { result } = await runReleaseStage({ mode: 'full', repoRoot: repo, ...NAMING, ...GIT });

      expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
    });
  });

  describe('safety checks shared by release() and finalize', () => {
    /** Installs a hook that always fails, in the given git directory. */
    function failingHook(gitDir: string, hook: string): void {
      const hooksDir = path.join(gitDir, 'hooks');
      fs.mkdirSync(hooksDir, { recursive: true });
      fs.writeFileSync(path.join(hooksDir, hook), '#!/bin/sh\necho "rejected by test hook" >&2\nexit 1\n', {
        mode: 0o755,
      });
      // Pin the hooks location in case a global core.hooksPath is set.
      git(gitDir, 'config', 'core.hooksPath', hooksDir);
    }

    it('release() refuses a dirty working tree', async () => {
      setupRepo();
      fs.writeFileSync(path.join(repo, 'uncommitted.txt'), 'x\n');

      await expect(release(repo)).rejects.toThrow(/Working directory is not clean/);
      expect(readVersion(repo)).toBe('1.0.0');
    });

    it('release() allows a dirty working tree in dry-run', async () => {
      setupRepo();
      fs.writeFileSync(path.join(repo, 'uncommitted.txt'), 'x\n');

      const result = await release(repo, { dryRun: true });

      expect(result.bumped).toBe(true);
    });

    it('release() fails without tagging when the commit fails', async () => {
      setupRepo();
      const headBefore = git(repo, 'rev-parse', 'HEAD');
      failingHook(path.join(repo, '.git'), 'pre-commit');

      await expect(release(repo)).rejects.toThrow(
        /release commit could not be created/,
      );
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(tags(repo)).toEqual(['v1.0.0']);
    });

    it('release() fails without tagging when the push fails', async () => {
      setupRepo();
      failingHook(path.join(tmp, 'remote.git'), 'pre-receive');

      await expect(release(repo)).rejects.toThrow(
        /created locally but could not be pushed/,
      );
      expect(git(repo, 'log', '-1', '--format=%s')).toBe('chore(release): demo 1.1.0');
      expect(tags(repo)).toEqual(['v1.0.0']);
      expect(remoteTags(repo)).toEqual(['v1.0.0']);
    });

    it('finalize keeps the state when the push fails, so it can be retried', async () => {
      setupRepo();
      await prepare(repo);
      const remoteHooks = path.join(tmp, 'remote.git');
      failingHook(remoteHooks, 'pre-receive');

      await expect(resumeAndFinalize(repo)).rejects.toThrow(
        /could not be pushed/,
      );
      expect(tags(repo)).toEqual(['v1.0.0']);
      expect(fs.existsSync(defaultStatePath(repo))).toBe(true);

      // Follow the error's advice: undo the local commit, fix the remote, retry.
      git(repo, 'reset', '--soft', 'HEAD~1');
      fs.rmSync(path.join(remoteHooks, 'hooks', 'pre-receive'));

      const result = await resumeAndFinalize(repo);

      expect(result.createdTags).toEqual([{ moduleId: ':', tag: 'v1.1.0' }]);
      expect(remoteTags(repo)).toContain('v1.1.0');
      expect(fs.existsSync(defaultStatePath(repo))).toBe(false);
    });
  });
});
