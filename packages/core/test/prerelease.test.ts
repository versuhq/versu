import { describe, it, expect } from 'vitest';
import * as semver from 'semver';
import { parseSemVer, addBuildMetadata, bumpSemVer, compareSemVer, generateTimestampPrereleaseId } from '../src/semver/index.js';
import { applySnapshotSuffix, isSnapshotVersion } from '../src/utils/versioning.js';

describe('Build Metadata Support', () => {
  describe('addBuildMetadata with string output', () => {
    it('should add build metadata to regular version', () => {
      const version = parseSemVer('1.2.3');
      const result = addBuildMetadata(version, 'abc123').raw;
      expect(result).toBe('1.2.3+abc123');
    });

    it('should add build metadata to prerelease version', () => {
      const version = parseSemVer('1.2.3-alpha.0');
      const result = addBuildMetadata(version, 'def456').raw;
      expect(result).toBe('1.2.3-alpha.0+def456');
    });

    it('should handle short SHA format', () => {
      const version = parseSemVer('2.1.0');
      const result = addBuildMetadata(version, '7a8b9c2').raw;
      expect(result).toBe('2.1.0+7a8b9c2');
    });

    it('should work with alpha prerelease', () => {
      const version = parseSemVer('3.0.0-alpha.1');
      const result = addBuildMetadata(version, 'build123').raw;
      expect(result).toBe('3.0.0-alpha.1+build123');
    });

    it('should handle zero version', () => {
      const version = parseSemVer('0.0.0');
      const result = addBuildMetadata(version, 'init').raw;
      expect(result).toBe('0.0.0+init');
    });
  });
});

describe('Timestamp-based Prerelease IDs', () => {
  describe('generateTimestampPrereleaseId', () => {
    it('should generate timestamp with base ID', () => {
      const testDate = new Date('2025-10-08T15:30:45Z');
      const result = generateTimestampPrereleaseId('alpha', testDate);
      expect(result).toBe('alpha.20251008.1530');
    });

    it('should handle different base IDs', () => {
      const testDate = new Date('2025-12-25T09:15:30Z');
      const result = generateTimestampPrereleaseId('beta', testDate);
      expect(result).toBe('beta.20251225.915');
    });

    it('should handle alpha base ID', () => {
      const testDate = new Date('2025-01-01T00:00:00Z');
      const result = generateTimestampPrereleaseId('alpha', testDate);
      expect(result).toBe('alpha.20250101.0');
    });

    it('pads the date but not the time, which semver forbids leading zeros in', () => {
      const testDate = new Date('2025-03-05T07:08:00Z');
      const result = generateTimestampPrereleaseId('rc', testDate);
      expect(result).toBe('rc.20250305.708');
    });

    it('gives valid versions that sort chronologically, at any time of day', () => {
      const times = ['00:00', '00:05', '07:08', '09:59', '10:00', '15:30', '23:59'];
      const versions = times.map((time) =>
        bumpSemVer(
          parseSemVer('1.0.0'),
          'preminor',
          generateTimestampPrereleaseId('alpha', new Date(`2025-03-05T${time}:00Z`)),
        ),
      );

      for (const version of versions) {
        expect(semver.valid(version.raw), version.raw).not.toBeNull();
      }
      expect([...versions].sort(compareSemVer).map((version) => version.raw)).toEqual(
        versions.map((version) => version.raw),
      );
      expect(versions.at(-1)!.raw).toBe('1.1.0-alpha.20250305.2359.0');
    });

    it('should handle end of year', () => {
      const testDate = new Date('2025-12-31T23:59:00Z');
      const result = generateTimestampPrereleaseId('dev', testDate);
      expect(result).toBe('dev.20251231.2359');
    });

    it('should use current time when no timestamp provided', () => {
      const result = generateTimestampPrereleaseId('alpha');
      
      // Just check that it has the right format
      expect(result).toMatch(/^alpha\.\d{8}\.(0|[1-9]\d{0,3})$/);
      
      // Extract and validate the timestamp is reasonable
      const parts = result.split('.');
      const dateStr = parts[1]; // YYYYMMDD
      const timeStr = parts[2]; // HHMM
      
      const year = parseInt(dateStr.substring(0, 4));
      const month = parseInt(dateStr.substring(4, 6));
      const day = parseInt(dateStr.substring(6, 8));
      const hour = Math.floor(parseInt(timeStr) / 100);
      const minute = parseInt(timeStr) % 100;
      
      expect(year).toBeGreaterThanOrEqual(2025);
      expect(month).toBeGreaterThanOrEqual(1);
      expect(month).toBeLessThanOrEqual(12);
      expect(day).toBeGreaterThanOrEqual(1);
      expect(day).toBeLessThanOrEqual(31);
      expect(hour).toBeGreaterThanOrEqual(0);
      expect(hour).toBeLessThanOrEqual(23);
      expect(minute).toBeGreaterThanOrEqual(0);
      expect(minute).toBeLessThanOrEqual(59);
    });
  });
});

describe('Snapshot Support', () => {
  describe('applySnapshotSuffix', () => {
    it('should add SNAPSHOT suffix to regular version', () => {
      const result = applySnapshotSuffix('1.2.3');
      expect(result).toBe('1.2.3-SNAPSHOT');
    });

    it('should not add SNAPSHOT if already present', () => {
      const result = applySnapshotSuffix('1.2.3-SNAPSHOT');
      expect(result).toBe('1.2.3-SNAPSHOT');
    });

    it('should work with prerelease versions', () => {
      const result = applySnapshotSuffix('1.2.3-alpha.0');
      expect(result).toBe('1.2.3-alpha.0-SNAPSHOT');
    });

    it('should work with build metadata versions', () => {
      const result = applySnapshotSuffix('1.2.3+abc1234');
      expect(result).toBe('1.2.3+abc1234-SNAPSHOT');
    });

    it('should work with complex versions', () => {
      const result = applySnapshotSuffix('1.2.3-alpha.20251008.1530+abc1234');
      expect(result).toBe('1.2.3-alpha.20251008.1530+abc1234-SNAPSHOT');
    });

    it('should handle zero version', () => {
      const result = applySnapshotSuffix('0.0.1');
      expect(result).toBe('0.0.1-SNAPSHOT');
    });
  });

  describe('isSnapshotVersion', () => {
    it('detects the -SNAPSHOT suffix', () => {
      expect(isSnapshotVersion('1.2.3-SNAPSHOT')).toBe(true);
      expect(isSnapshotVersion(applySnapshotSuffix('1.2.3'))).toBe(true);
      expect(isSnapshotVersion('1.2.3')).toBe(false);
      expect(isSnapshotVersion('1.2.3-alpha.0')).toBe(false);
    });
  });
});
