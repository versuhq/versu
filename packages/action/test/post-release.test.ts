import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { initLogger, type Logger, type ModuleChangeResult, type ReleaseResult } from '@versu/core';
import {
  GitHubClient,
  PostReleaseRunner,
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
        },
      ],
    ]);
    expect(createdReleases).toEqual([
      { moduleId: ':core', tag: 'core@1.1.0', url: 'https://github.test/releases/core@1.1.0' },
      { moduleId: ':app', tag: 'app@1.1.0', url: 'https://github.test/releases/app@1.1.0' },
    ]);
    expect(failures).toEqual([]);
    expect(octokit.rest.actions.createWorkflowDispatch).not.toHaveBeenCalled();
  });

  it('skips the release of an excluded module but still dispatches its publish workflow', async () => {
    const { createdReleases, dispatchedWorkflows } = await run({
      excludeFromRelease: ['@acme/app'],
      publishWorkflow: 'publish.yml',
    });

    expect(createdReleases.map((release) => release.tag)).toEqual(['core@1.1.0']);
    expect(dispatchedWorkflows).toEqual([
      { moduleId: ':core', tag: 'core@1.1.0', workflow: 'publish.yml' },
      { moduleId: ':app', tag: 'app@1.1.0', workflow: 'publish.yml' },
    ]);
  });

  it('dispatches the publish workflow at each tag, without releases when they are off', async () => {
    await run({ createReleases: false, publishWorkflow: 'publish.yml' });

    expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
    expect(octokit.rest.actions.createWorkflowDispatch.mock.calls).toEqual([
      [{ owner: 'acme', repo: 'widgets', workflow_id: 'publish.yml', ref: 'core@1.1.0' }],
      [{ owner: 'acme', repo: 'widgets', workflow_id: 'publish.yml', ref: 'app@1.1.0' }],
    ]);
  });

  it('does nothing when releases and publishing are both off', async () => {
    const { createdReleases, dispatchedWorkflows, failures } = await run({ createReleases: false });

    expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
    expect(octokit.rest.actions.createWorkflowDispatch).not.toHaveBeenCalled();
    expect({ createdReleases, dispatchedWorkflows, failures }).toEqual({
      createdReleases: [],
      dispatchedWorkflows: [],
      failures: [],
    });
  });

  it('records a failure and carries on with the remaining steps', async () => {
    octokit.rest.repos.createRelease.mockRejectedValueOnce(new Error('already_exists'));
    octokit.rest.actions.createWorkflowDispatch.mockRejectedValueOnce(new Error('not found'));

    const { createdReleases, dispatchedWorkflows, failures } = await run({ publishWorkflow: 'publish.yml' });

    expect(failures).toEqual([
      'GitHub release for core@1.1.0: already_exists',
      'Dispatching publish.yml for core@1.1.0: not found',
    ]);
    expect(createdReleases.map((release) => release.tag)).toEqual(['app@1.1.0']);
    expect(dispatchedWorkflows.map((dispatch) => dispatch.tag)).toEqual(['app@1.1.0']);
  });

  it('only logs in a dry run, going by the modules that would be tagged', async () => {
    result = {
      ...result,
      createdTags: [],
      // Not tagged: no declared version
      changedModules: [...result.changedModules, { ...change(':docs', '@acme/docs', 'docs@1.1.0'), declaredVersion: false }],
    };

    const { createdReleases, dispatchedWorkflows, failures } = await run({
      dryRun: true,
      excludeFromRelease: ['@acme/app'],
      publishWorkflow: 'publish.yml',
    });

    expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
    expect(octokit.rest.actions.createWorkflowDispatch).not.toHaveBeenCalled();
    expect({ createdReleases, dispatchedWorkflows, failures }).toEqual({
      createdReleases: [],
      dispatchedWorkflows: [],
      failures: [],
    });

    expect(logs).toEqual([
      'Would create GitHub release {"tag":"core@1.1.0"}',
      'Would dispatch publish workflow {"workflow":"publish.yml","ref":"core@1.1.0"}',
      'Would skip GitHub release, module is excluded {"tag":"app@1.1.0","module":"@acme/app"}',
      'Would dispatch publish workflow {"workflow":"publish.yml","ref":"app@1.1.0"}',
    ]);
  });
});
