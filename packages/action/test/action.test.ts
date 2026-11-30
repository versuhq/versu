import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as core from '@actions/core';
import { runReleaseStage, type ReleaseResult } from '@versu/core';
import { run } from '../src/action.js';
import * as github from '@actions/github';
import { fakeOctokit, type FakeOctokit } from './fake-octokit.js';

// Inputs come from a plain object; outputs and failures are recorded.
vi.mock('@actions/core', () => ({
  getInput: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  group: vi.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
}));

// Check what the action asks for, without running a release.
vi.mock('@versu/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@versu/core')>()),
  runReleaseStage: vi.fn(),
}));

// Fake the GitHub API; GitHubClient and the post-release steps run for real.
vi.mock('@actions/github', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@actions/github')>()),
  getOctokit: vi.fn(),
}));

const RESULT: ReleaseResult = {
  bumped: true,
  discoveredModules: [],
  changedModules: [
    {
      id: ':',
      name: 'widgets',
      path: '.',
      type: 'root',
      from: '1.0.0',
      to: '1.1.0',
      bumpType: 'minor',
      declaredVersion: true,
      isRelease: true,
      tagName: 'v1.1.0',
    },
  ],
  createdTags: [{ moduleId: ':', tag: 'v1.1.0' }],
  changelogPaths: [{ moduleId: ':', path: 'CHANGELOG.md' }],
  releaseNotesPaths: [],
};

let inputs: Record<string, string>;
let octokit: FakeOctokit;

function stageOptions(): Record<string, unknown> {
  expect(runReleaseStage).toHaveBeenCalledTimes(1);
  return vi.mocked(runReleaseStage).mock.calls[0]![0] as Record<string, unknown>;
}

function outputs(): Record<string, unknown> {
  return Object.fromEntries(vi.mocked(core.setOutput).mock.calls);
}

describe('GitHub Action', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inputs = {};
    // github-token falls back to a token, as action.yml defaults it to the workflow's
    vi.mocked(core.getInput).mockImplementation(
      (name: string) => inputs[name] ?? (name === 'github-token' ? 'token' : ''),
    );
    vi.mocked(runReleaseStage).mockResolvedValue({ result: RESULT, stateFile: null });
    process.env.GITHUB_REPOSITORY = 'acme/widgets';
    octokit = fakeOctokit();
    vi.mocked(github.getOctokit).mockReturnValue(octokit as unknown as ReturnType<typeof github.getOctokit>);
  });

  it('runs a full release by default, passing both stages\' inputs', async () => {
    inputs = { 'tag-version-prefix': 'v', 'push-changes': 'false', 'state-file': 'ignored.json' };

    await run();

    const options = stageOptions();
    expect(options).toMatchObject({
      mode: 'full',
      provider: 'github',
      tagVersionPrefix: 'v',
      pushChanges: false,
      sequentialTagPush: true,
    });
    expect(options).not.toHaveProperty('stateFile');
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('passes only prepare inputs in prepare mode, and reports the state file', async () => {
    inputs = { mode: 'prepare', 'state-file': 'state.json', 'prerelease-mode': 'true', 'push-changes': 'false' };
    vi.mocked(runReleaseStage).mockResolvedValue({ result: RESULT, stateFile: '/repo/state.json' });

    await run();

    const options = stageOptions();
    expect(options).toMatchObject({ mode: 'prepare', stateFile: 'state.json', prereleaseMode: true });
    for (const finalizeOnly of ['pushChanges', 'createTags', 'commitReleaseNotes', 'sequentialTagPush']) {
      expect(options).not.toHaveProperty(finalizeOnly);
    }
    expect(outputs()['state-file']).toBe('/repo/state.json');
  });

  it('passes only finalize inputs in finalize mode', async () => {
    inputs = { mode: 'finalize', 'state-file': 'state.json', 'create-tags': 'false', 'tag-version-prefix': 'v' };

    await run();

    const options = stageOptions();
    expect(options).toMatchObject({ mode: 'finalize', stateFile: 'state.json', createTags: false, sequentialTagPush: true });
    for (const prepareOnly of ['tagVersionPrefix', 'adapter', 'provider', 'prereleaseMode', 'generateChangelog']) {
      expect(options).not.toHaveProperty(prepareOnly);
    }
    expect(outputs()).not.toHaveProperty('state-file');
  });

  it('leaves empty inputs unset, so core defaults apply', async () => {
    await run();

    const options = stageOptions();
    for (const key of ['pushChanges', 'createTags', 'generateChangelog', 'prereleaseId', 'changelogFilename']) {
      expect(options[key]).toBeUndefined();
    }
    // These two default in the action itself
    expect(options.tagVersionPrefix).toBe('');
    expect(options.dryRun).toBe(false);
  });

  it('sets every output from the result', async () => {
    await run();

    expect(outputs()).toEqual({
      bumped: 'true',
      'discovered-modules': '[]',
      'changed-modules': JSON.stringify(RESULT.changedModules),
      'created-tags': JSON.stringify(RESULT.createdTags),
      'changelog-paths': JSON.stringify(RESULT.changelogPaths),
      'release-notes-paths': '[]',
      'created-releases': '[]',
      'dispatched-workflows': '[]',
    });
  });

  it('fails without releasing on an unknown mode', async () => {
    inputs = { mode: 'publish' };

    await run();

    expect(runReleaseStage).not.toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/Invalid mode "publish"/));
  });

  it('reports a failed release through setFailed', async () => {
    vi.mocked(runReleaseStage).mockRejectedValue(new Error('push rejected'));

    await run();

    expect(core.setFailed).toHaveBeenCalledWith('Action failed: push rejected');
  });
  describe('releases and publish dispatches', () => {
    beforeEach(() => {
      inputs = { 'create-releases': 'true', 'publish-workflow': 'publish.yml', 'github-token': 'token' };
    });

    it('creates a release per created tag and dispatches the publish workflow once', async () => {
      await run();

      expect(github.getOctokit).toHaveBeenCalledWith('token');
      expect(octokit.rest.repos.createRelease).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'widgets',
        tag_name: 'v1.1.0',
        name: 'v1.1.0',
        body: undefined,
        generate_release_notes: true,
      });
      expect(octokit.rest.actions.createWorkflowDispatch).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'widgets',
        workflow_id: 'publish.yml',
        ref: 'v1.1.0',
        inputs: { modules: JSON.stringify([{ name: 'widgets', version: '1.1.0', tag: 'v1.1.0' }]) },
      });
      expect(outputs()['created-releases']).toBe(
        JSON.stringify([{ moduleId: ':', tag: 'v1.1.0', url: 'https://github.test/releases/v1.1.0' }]),
      );
      expect(outputs()['dispatched-workflows']).toBe(
        JSON.stringify([
          { workflow: 'publish.yml', ref: 'v1.1.0', modules: [{ name: 'widgets', version: '1.1.0', tag: 'v1.1.0' }] },
        ]),
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('does not dispatch the publish workflow when every module is excluded from publishing', async () => {
      inputs['exclude-from-publish'] = 'widgets';

      await run();

      expect(octokit.rest.repos.createRelease).toHaveBeenCalled();
      expect(octokit.rest.actions.createWorkflowDispatch).not.toHaveBeenCalled();
      expect(outputs()['dispatched-workflows']).toBe('[]');
    });

    it('does nothing in prepare mode, which creates no tags', async () => {
      inputs.mode = 'prepare';

      await run();

      expect(github.getOctokit).not.toHaveBeenCalled();
      expect(outputs()).not.toHaveProperty('created-releases');
    });

    it('only logs in a dry run', async () => {
      inputs['dry-run'] = 'true';

      await run();

      expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
      expect(octokit.rest.actions.createWorkflowDispatch).not.toHaveBeenCalled();
      expect(outputs()['created-releases']).toBe('[]');
      expect(outputs()['dispatched-workflows']).toBe('[]');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('does nothing when nothing was tagged', async () => {
      vi.mocked(runReleaseStage).mockResolvedValue({ result: { ...RESULT, createdTags: [] }, stateFile: null });

      await run();

      expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
      expect(octokit.rest.actions.createWorkflowDispatch).not.toHaveBeenCalled();
      expect(outputs()['created-releases']).toBe('[]');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('fails without a token', async () => {
      inputs['github-token'] = '';

      await run();

      expect(github.getOctokit).not.toHaveBeenCalled();
      expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/github-token input is required/));
    });

    it('sets the outputs, then fails, when a step fails', async () => {
      octokit.rest.repos.createRelease.mockRejectedValue(new Error('already_exists'));

      await run();

      expect(octokit.rest.actions.createWorkflowDispatch).toHaveBeenCalled();
      expect(outputs()['created-releases']).toBe('[]');
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringMatching(/1 post-release step\(s\) failed:\n- GitHub release for v1\.1\.0: already_exists/),
      );
    });
  });
});
