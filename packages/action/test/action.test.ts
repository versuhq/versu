import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as core from '@actions/core';
import { runReleaseStage, type ReleaseResult } from '@versu/core';
import { run } from '../src/action.js';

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

const RESULT: ReleaseResult = {
  bumped: true,
  discoveredModules: [],
  changedModules: [],
  createdTags: [{ moduleId: ':', tag: 'v1.1.0' }],
  changelogPaths: [{ moduleId: ':', path: 'CHANGELOG.md' }],
  releaseNotesPaths: [],
};

let inputs: Record<string, string>;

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
    vi.mocked(core.getInput).mockImplementation((name: string) => inputs[name] ?? '');
    vi.mocked(runReleaseStage).mockResolvedValue({ result: RESULT, stateFile: null });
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
    for (const key of ['dryRun', 'pushChanges', 'createTags', 'generateChangelog', 'prereleaseId', 'changelogFilename']) {
      expect(options[key]).toBeUndefined();
    }
    expect(options.tagVersionPrefix).toBe('');
  });

  it('sets every output from the result', async () => {
    await run();

    expect(outputs()).toEqual({
      bumped: 'true',
      'discovered-modules': '[]',
      'changed-modules': '[]',
      'created-tags': JSON.stringify(RESULT.createdTags),
      'changelog-paths': JSON.stringify(RESULT.changelogPaths),
      'release-notes-paths': '[]',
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
});
