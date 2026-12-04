import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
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
    inputs = { mode: 'prepare', 'state-file': 'state.json', 'prerelease-mode': 'true', 'tag-prereleases': 'true', 'push-changes': 'false' };
    vi.mocked(runReleaseStage).mockResolvedValue({ result: RESULT, stateFile: '/repo/state.json' });

    await run();

    const options = stageOptions();
    expect(options).toMatchObject({ mode: 'prepare', stateFile: 'state.json', prereleaseMode: true, tagPrereleases: true });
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
    for (const prepareOnly of ['tagVersionPrefix', 'adapter', 'provider', 'prereleaseMode', 'tagPrereleases', 'generateChangelog']) {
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
    });
  });

  it('ignores release-name when create-releases is off', async () => {
    inputs = { 'release-name': 'Widgets {verison}' };

    await run();

    expect(runReleaseStage).toHaveBeenCalledTimes(1);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('fails without releasing on an unknown mode', async () => {
    inputs = { mode: 'publish' };

    await run();

    expect(runReleaseStage).not.toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/Invalid mode "publish"/));
  });

  describe('working-directory', () => {
    let workspace: string;
    const originalWorkspace = process.env.GITHUB_WORKSPACE;

    beforeEach(() => {
      workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-workspace-'));
      fs.mkdirSync(path.join(workspace, 'api'));
      process.env.GITHUB_WORKSPACE = workspace;
    });

    afterEach(() => {
      fs.rmSync(workspace, { recursive: true, force: true });
      if (originalWorkspace === undefined) delete process.env.GITHUB_WORKSPACE;
      else process.env.GITHUB_WORKSPACE = originalWorkspace;
    });

    it('versions the workspace by default', async () => {
      await run();

      expect(stageOptions().repoRoot).toBe(workspace);
    });

    it('versions the given directory, relative to the workspace', async () => {
      inputs = { 'working-directory': 'api', 'create-releases': 'true' };

      await run();

      expect(stageOptions().repoRoot).toBe(path.join(workspace, 'api'));
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('fails without releasing when the directory does not exist', async () => {
      inputs = { 'working-directory': 'web' };

      await run();

      expect(runReleaseStage).not.toHaveBeenCalled();
      expect(core.setFailed).toHaveBeenCalledWith(
        `Action failed: working-directory "${path.join(workspace, 'web')}" is not a directory`,
      );
    });
  });

  it('reports a failed release through setFailed', async () => {
    vi.mocked(runReleaseStage).mockRejectedValue(new Error('push rejected'));

    await run();

    expect(core.setFailed).toHaveBeenCalledWith('Action failed: push rejected');
  });
  describe('GitHub releases', () => {
    beforeEach(() => {
      inputs = { 'create-releases': 'true', 'github-token': 'token' };
    });

    it('creates a release per created tag', async () => {
      await run();

      expect(github.getOctokit).toHaveBeenCalledWith('token');
      expect(octokit.rest.repos.createRelease).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'widgets',
        tag_name: 'v1.1.0',
        name: 'v1.1.0',
        body: undefined,
        generate_release_notes: true,
        draft: false,
        prerelease: false,
      });
      expect(outputs()['created-releases']).toBe(
        JSON.stringify([{ moduleId: ':', tag: 'v1.1.0', id: 1, url: 'https://github.test/releases/v1.1.0', draft: false }]),
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('creates drafts titled from release-name', async () => {
      inputs['draft-releases'] = 'true';
      inputs['release-name'] = 'Widgets {version}';

      await run();

      expect(octokit.rest.repos.createRelease).toHaveBeenCalledWith(
        expect.objectContaining({ tag_name: 'v1.1.0', name: 'Widgets 1.1.0', draft: true }),
      );
      expect(JSON.parse(outputs()['created-releases'] as string)).toEqual([
        { moduleId: ':', tag: 'v1.1.0', id: 1, url: 'https://github.test/releases/v1.1.0', draft: true },
      ]);
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('fails before releasing on an unknown release-name placeholder', async () => {
      inputs['release-name'] = 'Widgets {verison}';

      await run();

      expect(runReleaseStage).not.toHaveBeenCalled();
      expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/Unknown placeholder\(s\) in release-name: \{verison\}/));
    });

    it('ignores release-name in prepare mode', async () => {
      inputs.mode = 'prepare';
      inputs['release-name'] = 'Widgets {verison}';

      await run();

      expect(runReleaseStage).toHaveBeenCalledTimes(1);
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('skips the modules listed in exclude-from-release', async () => {
      inputs['exclude-from-release'] = 'widgets';

      await run();

      expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
      expect(outputs()['created-releases']).toBe('[]');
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
      expect(outputs()['created-releases']).toBe('[]');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('does nothing when nothing was tagged', async () => {
      vi.mocked(runReleaseStage).mockResolvedValue({ result: { ...RESULT, createdTags: [] }, stateFile: null });

      await run();

      expect(octokit.rest.repos.createRelease).not.toHaveBeenCalled();
      expect(outputs()['created-releases']).toBe('[]');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it('fails without a token', async () => {
      inputs['github-token'] = '';

      await run();

      expect(github.getOctokit).not.toHaveBeenCalled();
      expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/github-token input is required/));
    });

    it('sets the outputs, then fails, when a release fails', async () => {
      octokit.rest.repos.createRelease.mockRejectedValue(new Error('already_exists'));

      await run();

      expect(outputs()['created-releases']).toBe('[]');
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringMatching(/1 GitHub release\(s\) failed:\n- GitHub release for v1\.1\.0: already_exists/),
      );
    });
  });
});
