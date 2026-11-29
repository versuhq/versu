import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseSemVer } from '../src/semver/index.js';
import {
  readReleaseState,
  writeReleaseState,
  RELEASE_STATE_SCHEMA_VERSION,
  ReleaseState,
} from '../src/services/release-state.js';

describe('release state file', () => {
  const state: ReleaseState = {
    schemaVersion: RELEASE_STATE_SCHEMA_VERSION,
    createdAt: '2026-11-28T00:00:00.000Z',
    headSha: 'a'.repeat(40),
    adapter: 'manual',
    dryRun: false,
    settings: {
      releaseNotesFilename: 'RELEASE.md',
    },
    bumped: true,
    discoveredModules: [
      {
        id: ':',
        name: 'demo',
        path: '.',
        type: 'root',
        affectedModules: new Set([':core']),
        version: parseSemVer('1.0.0'),
        declaredVersion: true,
        extra: 'kept',
      },
    ],
    changedModules: [],
    changelogPaths: [],
    releaseNotesPaths: [],
  };

  function tmpFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-state-'));
    return path.join(dir, 'nested', 'release-state.json');
  }

  it('round-trips modules, restoring Sets and parsed versions', async () => {
    const file = tmpFile();
    await writeReleaseState(file, state);

    const read = await readReleaseState(file);
    const module = read!.discoveredModules[0]!;

    expect(module.affectedModules).toEqual(new Set([':core']));
    expect(module.version.raw).toBe('1.0.0');
    expect(module.extra).toBe('kept');
    expect(read!.settings).toEqual(state.settings);
  });

  it('returns null when the file does not exist', async () => {
    expect(await readReleaseState(tmpFile())).toBeNull();
  });

  it('rejects an unknown schema version', async () => {
    const file = tmpFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 99 }));

    await expect(readReleaseState(file)).rejects.toThrow(/Unsupported release state schema version 99/);
  });

  it('rejects a malformed file', async () => {
    const file = tmpFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: RELEASE_STATE_SCHEMA_VERSION }));

    await expect(readReleaseState(file)).rejects.toThrow(/malformed/);
  });

  it('stores Sets as arrays and versions as strings on disk', async () => {
    const file = tmpFile();
    await writeReleaseState(file, state);

    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));

    expect(onDisk.discoveredModules[0]).toEqual({
      id: ':',
      name: 'demo',
      path: '.',
      type: 'root',
      affectedModules: [':core'],
      version: '1.0.0',
      declaredVersion: true,
      extra: 'kept',
    });
  });

  /** Writes a valid state, lets `mutate` break it, and returns the read error. */
  async function readBroken(mutate: (json: any) => void): Promise<Error> {
    const file = tmpFile();
    await writeReleaseState(file, state);
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    mutate(json);
    fs.writeFileSync(file, JSON.stringify(json));
    return readReleaseState(file).then(
      () => { throw new Error('expected readReleaseState to fail'); },
      (error: Error) => error,
    );
  }

  it('validates nested modules and names the bad field', async () => {
    const error = await readBroken((json) => {
      json.discoveredModules[0].affectedModules = ':core';
    });

    expect(error.message).toMatch(/Release state file is malformed/);
    expect(error.message).toMatch(/discoveredModules\[0\]\.affectedModules/);
  });

  it('rejects an invalid version string in a module', async () => {
    const error = await readBroken((json) => {
      json.discoveredModules[0].version = 'not-a-version';
    });

    expect(error.message).toMatch(/Invalid semantic version/);
    expect(error.message).toMatch(/discoveredModules\[0\]\.version/);
  });

  it('rejects an unknown bump type in a module change', async () => {
    const error = await readBroken((json) => {
      json.changedModules = [
        {
          id: ':', name: 'demo', path: '.', type: 'root', from: '1.0.0', to: '1.1.0',
          bumpType: 'huge', declaredVersion: true, isRelease: true,
        },
      ];
    });

    expect(error.message).toMatch(/changedModules\[0\]\.bumpType/);
  });
});
