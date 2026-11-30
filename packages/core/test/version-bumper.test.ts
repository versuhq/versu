import { describe, it, expect } from 'vitest';
import type { Module } from '../src/adapters/project-information.js';
import { DEFAULT_CONFIG } from '../src/config/defaults.js';
import { MapModuleRegistry } from '../src/services/module-registry.js';
import { VersionBumper } from '../src/services/version-bumper.js';
import { parseSemVer } from '../src/semver/index.js';

/** A project where each module id lists the ids it affects, in registry order. */
function bumper(affects: Record<string, string[]>): VersionBumper {
  const modules = new Map<string, Module>(
    Object.entries(affects).map(([id, affected]) => [
      id,
      {
        id,
        name: id,
        path: '.',
        type: id === ':' ? 'root' : 'module',
        affectedModules: new Set(affected),
        version: parseSemVer('1.0.0'),
        declaredVersion: true,
      },
    ]),
  );

  return new VersionBumper(new MapModuleRegistry({ moduleIds: [...modules.keys()], modules, rootModule: ':' }), {
    prereleaseMode: false,
    bumpUnchanged: false,
    // Processes every module without any commits, so only the order matters
    addBuildMetadata: true,
    appendSnapshot: false,
    adapter: { id: 'test', capabilities: { supportsSnapshots: false } },
    timestampVersions: false,
    prereleaseId: 'alpha',
    repoRoot: '.',
    config: DEFAULT_CONFIG,
  });
}

async function releaseOrder(affects: Record<string, string[]>): Promise<string[]> {
  const changes = await bumper(affects).calculateVersionBumps(new Map());
  return changes.map((change) => change.module.id);
}

describe('VersionBumper release order', () => {
  it('puts a module before the modules it affects', async () => {
    // core is used by cli and action; the root contains them all
    expect(
      await releaseOrder({ ':': [':action', ':cli', ':core'], ':action': [], ':cli': [], ':core': [':action', ':cli'] }),
    ).toEqual([':', ':core', ':action', ':cli']);
  });

  it('keeps the registry order between unrelated modules', async () => {
    expect(await releaseOrder({ ':c': [], ':a': [], ':b': [] })).toEqual([':c', ':a', ':b']);
  });

  it('keeps the registry order inside a cycle, and still orders around it', async () => {
    // a and b affect each other; both affect c
    expect(await releaseOrder({ ':c': [], ':b': [':a', ':c'], ':a': [':b', ':c'] })).toEqual([':b', ':a', ':c']);
  });
});
