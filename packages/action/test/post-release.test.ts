import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { initLogger, type Logger, type ModuleChangeResult, type ReleaseResult } from '@versu/core';
import {
  GitHubClient,
  PostReleaseRunner,
  isPrereleaseVersion,
  renderReleaseName,
  validateReleaseName,
  type GitHubContext,
  type Octokit,
  type PostReleaseOptions,
} from '../src/github/post-release.js';
import { fakeOctokit, type FakeOctokit } from './fake-octokit.js';

const change = (id: string, name: string, tagName: string): ModuleChangeResult => ({
  id,
  name,
  path: '.',
  type: 'module',
  from: '1.0.0',
  to: '1.1.0',
  bumpType: 'minor',
  declaredVersion: true,
  isRelease: true,
  tagName,
});

describe('post-release steps', () => {
  let tmp: string;
  let octokit: FakeOctokit;
  let logs: string[];
  let result: ReleaseResult;

  const options = (overrides: Partial<PostReleaseOptions> = {}): PostReleaseOptions => ({
    repoRoot: tmp,
    createReleases: true,
    excludeFromRelease: [],
    draftReleases: false,
    releaseName: '{tag}',
    dryRun: false,
    ...overrides,
  });

  // Only `repo` is read from the context
  const context = { repo: { owner: 'acme', repo: 'widgets' } } as GitHubContext;

  // GitHubClient runs for real, on top of a fake Octokit
  const run = (overrides?: Partial<PostReleaseOptions>) =>
    new PostReleaseRunner(new GitHubClient(octokit as unknown as Octokit, context)).run(result, options(overrides));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-releases-'));
    fs.writeFileSync(path.join(tmp, 'CORE-RELEASE.md'), '# core notes\n');

    octokit = fakeOctokit();

    logs = [];
    const logger: Logger = {
      debug() {},
      info: (message, context) => logs.push(`${String(message)} ${JSON.stringify(context ?? {})}`),
      warning() {},
      error() {},
      child: () => logger,
      group: async (_name, fn) => fn(),
      startGroup() {},
      endGroup() {},
    };
    initLogger(logger);

    result = {
      bumped: true,
      discoveredModules: [],
      changedModules: [change(':core', '@acme/core', 'core@1.1.0'), change(':app', '@acme/app', 'app@1.1.0')],
      // Relative paths resolve against the repository root
      releaseNotesPaths: [{ moduleId: ':core', path: 'CORE-RELEASE.md' }],
      changelogPaths: [],
      createdTags: [
        { moduleId: ':core', tag: 'core@1.1.0' },
        { moduleId: ':app', tag: 'app@1.1.0' },
      ],
    };
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('creates a release per created tag, with the release notes as the body when there are any', async () => {
    const { createdReleases, failures } = await run();

    expect(octokit.rest.repos.createRelease.mock.calls).toEqual([
      [
        {
          owner: 'acme',
          repo: 'widgets',
          tag_name: 'core@1.1.0',
          name: 'core@1.1.0',
          body: '# core notes\n',
          generate_release_notes: false,
          draft: false,
          prerelease: false,
        },
      ],
      [
        {
          owner: 'acme',
          repo: 'widgets',
          tag_name: 'app@1.1.0',
          name: 'app@1.1.0',
          body: undefined,
          generate_release_notes: true,
          draft: false,
          prerelease: false,
        },
      ],
    ]);
    expect(createdReleases).toEqual([
      { moduleId: ':core', tag: 'core@1.1.0', id: 1, url: 'https://github.test/releases/core@1.1.0', draft: false },
      { moduleId: ':app', tag: 'app@1.1.0', id: 2, url: 'https://github.test/releases/app@1.1.0', draft: false },
    ]);
    expect(failures).toEqual([]);
  });

  it('creates drafts with draft-releases, and reports them as drafts', async () => {
    const { createdReleases } = await run({ draftReleases: true });

    for (const [params] of octokit.rest.repos.createRelease.mock.calls) {
      expect(params).toMatchObject({ draft: true });
    }
    expect(createdReleases.map(({ tag, id, draft }) => ({ tag, id, draft }))).toEqual([
      { tag: 'core@1.1.0', id: 1, draft: true },
      { tag: 'app@1.1.0', id: 2, draft: true },
    ]);
  });

  it('titles each release from the release-name template', async () => {
    await run({ releaseName: '{module} {version} ({tag})' });

    expect(octokit.rest.repos.createRelease.mock.calls.map(([params]) => params.name)).toEqual([
      '@acme/core 1.1.0 (core@1.1.0)',
      '@acme/app 1.1.0 (app@1.1.0)',
    ]);
  });

  it('marks the release of a pre-release version as a pre-release', async () => {
    result = {
      ...result,
      changedModules: [
        { ...change(':core', '@acme/core', 'core@1.2.0-rc.1'), to: '1.2.0-rc.1', isRelease: false },
        result.changedModules[1]!,
      ],
      createdTags: [
        { moduleId: ':core', tag: 'core@1.2.0-rc.1' },
        { moduleId: ':app', tag: 'app@1.1.0' },
      ],
    };

    await run({ releaseName: '{module} {version}' });

    expect(octokit.rest.repos.createRelease.mock.calls.map(([params]) => [params.name, params.prerelease])).toEqual([
      ['@acme/core 1.2.0-rc.1', true],
      ['@acme/app 1.1.0', false],
    ]);
  });

  it('skips the release of an excluded module', async () => {
    const { createdReleases } = await run({ excludeFromRelease: ['@acme/app'] });

    expect(createdReleases.map((release) => release.tag)).toEqual(['core@1.1.0']);
    expect(logs).toContain('Skipping GitHub release, module is excluded {"tag":"app@1.1.0","module":"@acme/app"}');
  });

  it('does nothing when releases are off', async () => {
    const { createdReleases, failures } = await run({ createReleases: false });

    expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
    expect({ createdReleases, failures }).toEqual({ createdReleases: [], failures: [] });
  });

  it('records a failure and carries on with the remaining releases', async () => {
    octokit.rest.repos.createRelease.mockRejectedValueOnce(new Error('already_exists'));

    const { createdReleases, failures } = await run();

    expect(failures).toEqual(['GitHub release for core@1.1.0: already_exists']);
    expect(createdReleases.map((release) => release.tag)).toEqual(['app@1.1.0']);
  });

  it('only logs in a dry run, going by the modules that would be tagged', async () => {
    result = {
      ...result,
      createdTags: [],
      // Not tagged: no declared version
      changedModules: [...result.changedModules, { ...change(':docs', '@acme/docs', 'docs@1.1.0'), declaredVersion: false }],
    };

    const { createdReleases, failures } = await run({ dryRun: true, excludeFromRelease: ['@acme/app'] });

    expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
    expect({ createdReleases, failures }).toEqual({ createdReleases: [], failures: [] });
    expect(logs).toEqual([
      'Would create GitHub release {"tag":"core@1.1.0","name":"core@1.1.0","draft":false,"prerelease":false}',
      'Would skip GitHub release, module is excluded {"tag":"app@1.1.0","module":"@acme/app"}',
    ]);
  });
});

describe('pre-release versions', () => {
  it.each([
    ['1.2.0-rc.1', true],
    ['1.2.0-alpha.0', true],
    ['1.2.0-alpha.20261201.1200+abc1234', true],
    ['1.2.0-SNAPSHOT', true],
    ['1.2.0', false],
    ['1.2.0+abc1234', false],
    ['not-a-version', false],
  ])('%s is a pre-release: %s', (version, expected) => {
    expect(isPrereleaseVersion(version)).toBe(expected);
  });
});

describe('release name templates', () => {
  const values = { tag: 'kumi@0.10.0', version: '0.10.0', module: 'kumi' };

  it('replaces every placeholder, as often as it appears', () => {
    expect(renderReleaseName('Kumi {version}', values)).toBe('Kumi 0.10.0');
    expect(renderReleaseName('{module} {version} / {version}', values)).toBe('kumi 0.10.0 / 0.10.0');
    expect(renderReleaseName('{tag}', values)).toBe('kumi@0.10.0');
  });

  it('accepts the known placeholders and plain text', () => {
    expect(() => validateReleaseName('{module} {version} ({tag})')).not.toThrow();
    expect(() => validateReleaseName('Kumi')).not.toThrow();
  });

  it('rejects unknown placeholders, naming them', () => {
    expect(() => validateReleaseName('Kumi {verison} {name}')).toThrow(
      'Unknown placeholder(s) in release-name: {verison}, {name}. Expected {tag}, {version}, {module}',
    );
    expect(() => validateReleaseName('{constructor}')).toThrow(/\{constructor\}/);
  });
});
