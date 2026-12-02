import { describe, it, expect } from 'vitest';
import { parseSemVer, formatSemVer, bumpSemVer, compareSemVer, maxBumpType, addBuildMetadata, isSameVersion } from '../src/semver/index.js';

describe('SemVer Utilities', () => {
  describe('parseSemVer', () => {
    it('should parse basic semantic versions', () => {
      const result = parseSemVer('1.2.3');
      expect(result.major).toBe(1);
      expect(result.minor).toBe(2);
      expect(result.patch).toBe(3);
    });

    it('should parse versions with prerelease', () => {
      const result = parseSemVer('1.2.3-alpha.1');
      expect(result.major).toBe(1);
      expect(result.minor).toBe(2);
      expect(result.patch).toBe(3);
      expect(result.prerelease).toEqual(['alpha', 1]);
    });

    it('should parse versions with build metadata', () => {
      const result = parseSemVer('1.2.3+build.1');
      expect(result.major).toBe(1);
      expect(result.minor).toBe(2);
      expect(result.patch).toBe(3);
      expect(result.build).toEqual(['build', '1']);
    });

    it('should handle versions with v prefix', () => {
      const result = parseSemVer('v1.2.3');
      expect(result.major).toBe(1);
      expect(result.minor).toBe(2);
      expect(result.patch).toBe(3);
    });

    it('should throw on invalid versions', () => {
      expect(() => parseSemVer('1.2')).toThrow('Invalid semantic version');
      expect(() => parseSemVer('invalid')).toThrow('Invalid semantic version');
    });
  });

  describe('formatSemVer', () => {
    it('should format basic versions', () => {
      const version = parseSemVer('1.2.3');
      expect(formatSemVer(version)).toBe('1.2.3');
    });

    it('should format versions with prerelease', () => {
      const version = parseSemVer('1.2.3-alpha.1');
      expect(formatSemVer(version)).toBe('1.2.3-alpha.1');
    });

    it('should format versions with build metadata', () => {
      const version = parseSemVer('1.2.3+build.1');
      expect(formatSemVer(version)).toBe('1.2.3+build.1');
    });
  });

  describe('bumpSemVer', () => {
    const version = parseSemVer('1.2.3');

    it('should bump major version', () => {
      const bumped = bumpSemVer(version, 'major');
      expect(bumped.major).toBe(2);
      expect(bumped.minor).toBe(0);
      expect(bumped.patch).toBe(0);
    });

    it('should bump minor version', () => {
      const bumped = bumpSemVer(version, 'minor');
      expect(bumped.major).toBe(1);
      expect(bumped.minor).toBe(3);
      expect(bumped.patch).toBe(0);
    });

    it('should bump patch version', () => {
      const bumped = bumpSemVer(version, 'patch');
      expect(bumped.major).toBe(1);
      expect(bumped.minor).toBe(2);
      expect(bumped.patch).toBe(4);
    });

    it('should not bump for none type', () => {
      const bumped = bumpSemVer(version, 'none');
      expect(bumped).toBe(version);
    });

    describe('from a pre-release', () => {
      it.each([
        // Already on the way to the bump's target: only the counter moves
        ['1.1.0-rc.0', 'preminor', 'rc', '1.1.0-rc.1'],
        ['1.1.0-rc.0', 'prepatch', 'rc', '1.1.0-rc.1'],
        ['1.1.1-rc.3', 'prepatch', 'rc', '1.1.1-rc.4'],
        ['2.0.0-rc.0', 'premajor', 'rc', '2.0.0-rc.1'],
        ['2.0.0-rc.0', 'preminor', 'rc', '2.0.0-rc.1'],
        // A new identifier starts its own counter
        ['1.1.0-beta.3', 'preminor', 'rc', '1.1.0-rc.0'],
        // The bump outgrows the pre-release: the core version moves
        ['1.1.0-rc.2', 'premajor', 'rc', '2.0.0-rc.0'],
        ['1.1.1-rc.0', 'preminor', 'rc', '1.2.0-rc.0'],
        ['1.1.1-rc.0', 'premajor', 'rc', '2.0.0-rc.0'],
        // Build metadata doesn't get in the way
        ['1.1.0-rc.0+abc1234', 'preminor', 'rc', '1.1.0-rc.1'],
        // Other bumps keep semver's behavior
        ['1.1.0-rc.0', 'prerelease', 'rc', '1.1.0-rc.1'],
        ['1.1.0-rc.0', 'minor', undefined, '1.1.0'],
        ['1.1.1-rc.0', 'minor', undefined, '1.2.0'],
      ] as const)('%s + %s (%s) gives %s', (from, bumpType, id, expected) => {
        expect(bumpSemVer(parseSemVer(from), bumpType, id).raw).toBe(expected);
      });

      it('refuses a bump that would give a lower version', () => {
        expect(() => bumpSemVer(parseSemVer('1.1.0-rc.0'), 'preminor', 'beta')).toThrow(
          'Bumping 1.1.0-rc.0 would give 1.1.0-beta.0, a lower version',
        );
        expect(() => bumpSemVer(parseSemVer('1.1.0-beta.0'), 'prerelease', 'alpha')).toThrow(/a lower version/);
      });

      it('still bumps the core version of a stable version', () => {
        expect(bumpSemVer(parseSemVer('1.0.0'), 'preminor', 'rc').raw).toBe('1.1.0-rc.0');
      });
    });
  });

  describe('compareSemVer', () => {
    it('should compare versions correctly', () => {
      const v1 = parseSemVer('1.0.0');
      const v2 = parseSemVer('1.0.1');
      const v3 = parseSemVer('1.1.0');
      const v4 = parseSemVer('2.0.0');

      expect(compareSemVer(v1, v2)).toBeLessThan(0);
      expect(compareSemVer(v2, v1)).toBeGreaterThan(0);
      expect(compareSemVer(v1, v1)).toBe(0);
      expect(compareSemVer(v1, v3)).toBeLessThan(0);
      expect(compareSemVer(v1, v4)).toBeLessThan(0);
    });
  });

  describe('maxBumpType', () => {
    it('should return the highest bump type', () => {
      expect(maxBumpType(['patch', 'minor'])).toBe('minor');
      expect(maxBumpType(['patch', 'major', 'minor'])).toBe('major');
      expect(maxBumpType(['none', 'patch'])).toBe('patch');
      expect(maxBumpType(['none'])).toBe('none');
    });
  });

  describe('addBuildMetadata', () => {
    it('should add build metadata to regular version', () => {
      const version = parseSemVer('1.2.3');
      const result = addBuildMetadata(version, 'abc123');
      
      expect(result.major).toBe(1);
      expect(result.minor).toBe(2);
      expect(result.patch).toBe(3);
      expect(result.build).toEqual(['abc123']);
      expect(result.raw).toBe('1.2.3+abc123');
    });

    it('should add build metadata to prerelease version', () => {
      const version = parseSemVer('2.1.0-alpha.1');
      const result = addBuildMetadata(version, 'def456');
      
      expect(result.major).toBe(2);
      expect(result.minor).toBe(1);
      expect(result.patch).toBe(0);
      expect(result.prerelease).toEqual(['alpha', 1]);
      expect(result.build).toEqual(['def456']);
      expect(result.raw).toBe('2.1.0-alpha.1+def456');
    });

    it('should handle complex build metadata', () => {
      const version = parseSemVer('1.0.0');
      const result = addBuildMetadata(version, 'build.1.sha.abc123');
      
      expect(result.build).toEqual(['build', '1', 'sha', 'abc123']);
      expect(result.raw).toBe('1.0.0+build.1.sha.abc123');
    });
  });
});

describe('isSameVersion', () => {
  it.each([
    ['1.3.0', '1.3.0', true],
    ['v1.3.0', '1.3.0', true],
    ['1.3.0-SNAPSHOT', '1.3.0-SNAPSHOT', true],
    ['1.3.0-alpha.1', '1.3.0-alpha.1', true],
    ['1.3.0+abc123', '1.3.0+abc123', true],
    ['1.3.1', '1.3.0', false],
    ['1.3.0', '1.3.0-SNAPSHOT', false],
    ['1.3.0+abc123', '1.3.0+def456', false],
    ['1.3.0+abc123', '1.3.0', false],
  ])('%s on disk vs %s planned -> %s', (actual, expected, same) => {
    expect(isSameVersion(parseSemVer(actual), expected)).toBe(same);
  });

  it('treats an unparseable planned version as a mismatch', () => {
    expect(isSameVersion(parseSemVer('1.3.0'), 'not-a-version')).toBe(false);
  });
});
