import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CommitAnalyzer } from '../src/services/commit-analyzer.js';
import * as gitIndex from '../src/git/index.js';
import { parseSemVer } from '../src/semver/index.js';
import { MapModuleRegistry, ModuleRegistry } from '../src/services/module-registry.js';
import { Module, ProjectInformation } from '../src/adapters/project-information.js';
import { Commit } from 'conventional-commits-parser';

// Mock the git module
vi.mock('../src/git/index.js', () => ({
  getCommitsSinceLastTag: vi.fn(),
  getCommitsInRange: vi.fn(),
  getModuleTagName: vi.fn((name: string, version: string) => `${name}@${version}`),
  findVersionTag: vi.fn(),
}));

describe('CommitAnalyzer - Child Module Exclusion', () => {
  let moduleRegistry: ModuleRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('child module path exclusion', () => {
    it('should pass child module paths to git exclusion for parent modules', async () => {
      // Setup hierarchy with parent and child modules
      const modules = new Map<string, Module>([
        [':core', {
          id: ':core',
          name: 'core',
          path: './core',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':core:api', {
          id: ':core:api',
          name: 'api',
          path: './core/api',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':core:impl', {
          id: ':core:impl',
          name: 'impl',
          path: './core/impl',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
      ]);

      const hierarchyResult: ProjectInformation = {
        moduleIds: [':core', ':core:api', ':core:impl'],
        modules,
        rootModule: ':',
      };

      moduleRegistry = new MapModuleRegistry(hierarchyResult);

      // Mock commits - git will handle exclusion natively
      const coreCommits: Commit[] = [
        { hash: 'ghi789', type: 'feat', subject: 'add core feature' } as unknown as Commit,
      ];
      const apiCommits: Commit[] = [
        { hash: 'abc123', type: 'feat', subject: 'add api feature' } as unknown as Commit,
      ];
      const implCommits: Commit[] = [
        { hash: 'def456', type: 'fix', subject: 'fix impl bug' } as unknown as Commit,
      ];

      // Mock getCommitsSinceLastTag to return different commits based on excludePaths
      vi.mocked(gitIndex.getCommitsSinceLastTag).mockImplementation(
        async (projectInfo, _tagVersionPrefix, _stripModulePrefix, _options, excludePaths = []) => {
          if (projectInfo.path === './core') {
            // Core should have called with exclusions for api and impl
            expect(excludePaths).toContain('./core/api');
            expect(excludePaths).toContain('./core/impl');
            return { commits: coreCommits, lastTag: null };
          } else if (projectInfo.path === './core/api') {
            // API has no child modules
            expect(excludePaths).toEqual([]);
            return { commits: apiCommits, lastTag: null };
          } else if (projectInfo.path === './core/impl') {
            // Impl has no child modules
            expect(excludePaths).toEqual([]);
            return { commits: implCommits, lastTag: null };
          }
          return { commits: [], lastTag: null };
        }
      );

      // Analyze commits
      const commitAnalyzer = new CommitAnalyzer(moduleRegistry, '/repo');
      const result = await commitAnalyzer.analyzeCommitsSinceLastRelease('v', false);

      // Verify each module got the correct commits
      expect(result.get(':core')).toEqual({commits: coreCommits, lastTag: null});
      expect(result.get(':core:api')).toEqual({commits: apiCommits, lastTag: null});
      expect(result.get(':core:impl')).toEqual({commits: implCommits, lastTag: null});
    });

    it('should handle multi-level nested modules correctly', async () => {
      const modules = new Map<string, Module>([
        [':services', {
          id: ':services',
          name: 'services',
          path: './services',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':services:api', {
          id: ':services:api',
          name: 'api',
          path: './services/api',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':services:api:v1', {
          id: ':services:api:v1',
          name: 'v1',
          path: './services/api/v1',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
      ]);

      const hierarchyResult: ProjectInformation = {
        moduleIds: [':services', ':services:api', ':services:api:v1'],
        modules,
        rootModule: ':',
      };

      moduleRegistry = new MapModuleRegistry(hierarchyResult);

      vi.mocked(gitIndex.getCommitsSinceLastTag).mockImplementation(
        async (projectInfo, _tagVersionPrefix, _stripModulePrefix, _options, excludePaths = []) => {
          if (projectInfo.path === './services') {
            // Services should exclude both api and api/v1
            expect(excludePaths).toContain('./services/api');
            expect(excludePaths).toContain('./services/api/v1');
            return { commits: [{ hash: 'svc123', type: 'feat', subject: 'service update' } as unknown as Commit], lastTag: null };
          } else if (projectInfo.path === './services/api') {
            // API should exclude only v1
            expect(excludePaths).toContain('./services/api/v1');
            expect(excludePaths).not.toContain('./services/api');
            return { commits: [{ hash: 'api456', type: 'fix', subject: 'api fix' } as unknown as Commit], lastTag: null };
          } else if (projectInfo.path === './services/api/v1') {
            // V1 has no children
            expect(excludePaths).toEqual([]);
            return { commits: [{ hash: 'v1789', type: 'feat', subject: 'v1 feature' } as unknown as Commit], lastTag: null };
          }
          return { commits: [], lastTag: null };
        }
      );

      const commitAnalyzer = new CommitAnalyzer(moduleRegistry, '/repo');
      await commitAnalyzer.analyzeCommitsSinceLastRelease('v', false);

      // Verify the mock was called with correct exclusions (assertions are in mock implementation)
      expect(vi.mocked(gitIndex.getCommitsSinceLastTag)).toHaveBeenCalledTimes(3);
    });

    it('should handle root module correctly by excluding all submodules', async () => {
      const modules = new Map<string, Module>([
        [':', {
          id: ':',
          name: 'root',
          path: '.',
          type: 'root',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':core', {
          id: ':core',
          name: 'core',
          path: './core',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':utils', {
          id: ':utils',
          name: 'utils',
          path: './utils',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
      ]);

      const hierarchyResult: ProjectInformation = {
        moduleIds: [':', ':core', ':utils'],
        modules,
        rootModule: ':',
      };

      moduleRegistry = new MapModuleRegistry(hierarchyResult);

      const rootCommits: Commit[] = [
        { hash: 'root123', type: 'feat', subject: 'update root build file' } as unknown as Commit,
      ];

      vi.mocked(gitIndex.getCommitsSinceLastTag).mockImplementation(
        async (projectInfo, _tagVersionPrefix, _stripModulePrefix, _options, excludePaths = []) => {
          if (projectInfo.path === '.') {
            // Root should exclude all submodules
            expect(excludePaths).toContain('./core');
            expect(excludePaths).toContain('./utils');
            expect(excludePaths.length).toBe(2);
            return { commits: rootCommits, lastTag: null };
          }
          return { commits: [], lastTag: null };
        }
      );

      const commitAnalyzer = new CommitAnalyzer(moduleRegistry, '/repo');
      const result = await commitAnalyzer.analyzeCommitsSinceLastRelease('v', false);

      // Root should have its commits with all submodules excluded
      expect(result.get(':')).toEqual({commits: rootCommits, lastTag: null});
    });

    it('should handle modules with no child modules (no exclusions)', async () => {
      const modules = new Map<string, Module>([
        [':utils', {
          id: ':utils',
          name: 'utils',
          path: './utils',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
        [':services', {
          id: ':services',
          name: 'services',
          path: './services',
          type: 'module',
          affectedModules: new Set(),
          version: parseSemVer('1.0.0'),
          declaredVersion: true,
        }],
      ]);

      const hierarchyResult: ProjectInformation = {
        moduleIds: [':utils', ':services'],
        modules,
        rootModule: ':',
      };

      moduleRegistry = new MapModuleRegistry(hierarchyResult);

      const utilsCommits: Commit[] = [
        { hash: 'utils123', type: 'feat', subject: 'add util' } as unknown as Commit,
      ];
      const servicesCommits: Commit[] = [
        { hash: 'svc456', type: 'fix', subject: 'fix service' } as unknown as Commit,
      ];

      vi.mocked(gitIndex.getCommitsSinceLastTag).mockImplementation(
        async (projectInfo, _tagVersionPrefix, _stripModulePrefix, _options, excludePaths = []) => {
          // Neither module has child modules, so excludePaths should be empty
          expect(excludePaths).toEqual([]);
          
          if (projectInfo.path === './utils') {
            return { commits: utilsCommits, lastTag: null };
          } else if (projectInfo.path === './services') {
            return { commits: servicesCommits, lastTag: null };
          }
          return { commits: [], lastTag: null };
        }
      );

      const commitAnalyzer = new CommitAnalyzer(moduleRegistry, '/repo');
      const result = await commitAnalyzer.analyzeCommitsSinceLastRelease('v', false);

      // Both modules should get their commits without any filtering
      expect(result.get(':utils')).toEqual({commits: utilsCommits, lastTag: null});
      expect(result.get(':services')).toEqual({commits: servicesCommits, lastTag: null});
    });
  });
});

describe('CommitAnalyzer - commits since a tagged pre-release', () => {
  const fix = { hash: 'abc123', type: 'fix', subject: 'fix a bug' } as unknown as Commit;

  function analyzer(): CommitAnalyzer {
    const modules = new Map<string, Module>([
      [':core', {
        id: ':core',
        name: 'core',
        path: './core',
        type: 'module',
        affectedModules: new Set(),
        // A later run's build metadata, not the one the tag was created with
        version: parseSemVer('1.1.0-rc.0+def5678'),
        declaredVersion: true,
      }],
    ]);
    return new CommitAnalyzer(new MapModuleRegistry({ moduleIds: [':core'], modules, rootModule: ':' }), '/repo');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(gitIndex.getCommitsSinceLastTag).mockResolvedValue({ commits: [fix], lastTag: 'core@1.0.0' });
    vi.mocked(gitIndex.findVersionTag).mockResolvedValue('core@1.1.0-rc.0+abc1234');
    vi.mocked(gitIndex.getCommitsInRange).mockResolvedValue([fix]);
  });

  it('reads them in pre-release mode, from the version\'s tag whatever its build metadata', async () => {
    const result = await analyzer().analyzeCommitsSinceLastRelease('', false, undefined, true);

    expect(result.get(':core')?.sinceVersionTag).toEqual({ tag: 'core@1.1.0-rc.0+abc1234', commits: [fix] });
    expect(gitIndex.findVersionTag).toHaveBeenCalledWith('core@1.1.0-rc.0', { cwd: '/repo' });
    // Strict, so a git error fails instead of reading as "no changes"
    expect(gitIndex.getCommitsInRange).toHaveBeenCalledWith(
      'core@1.1.0-rc.0+abc1234..HEAD',
      './core',
      { cwd: '/repo' },
      [],
      true,
    );
  });

  it('skips them outside pre-release mode', async () => {
    const result = await analyzer().analyzeCommitsSinceLastRelease('', false);

    expect(result.get(':core')).toEqual({ commits: [fix], lastTag: 'core@1.0.0' });
    expect(gitIndex.findVersionTag).not.toHaveBeenCalled();
  });

  it('leaves them out when the pre-release has no tag', async () => {
    vi.mocked(gitIndex.findVersionTag).mockResolvedValue(null);

    const result = await analyzer().analyzeCommitsSinceLastRelease('', false, undefined, true);

    expect(result.get(':core')).not.toHaveProperty('sinceVersionTag');
    expect(gitIndex.getCommitsInRange).not.toHaveBeenCalled();
  });

  it('fails when they can\'t be read', async () => {
    vi.mocked(gitIndex.getCommitsInRange).mockRejectedValue(new Error('git log failed'));

    await expect(analyzer().analyzeCommitsSinceLastRelease('', false, undefined, true)).rejects.toThrow('git log failed');
  });
});
