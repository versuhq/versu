import { describe, it, expect } from 'vitest';
import {
  DEFAULT_FINALIZE_OPTIONS,
  DEFAULT_PREPARE_OPTIONS,
  resolveFinalizeOptions,
  resolvePrepareOptions,
  resolveResumeOptions,
  validateReleaseOptions,
} from '../src/services/release-options.js';
import { Versu } from '../src/services/versu.js';

describe('release options', () => {
  it('applies the defaults to omitted options', () => {
    expect(resolvePrepareOptions({})).toEqual(DEFAULT_PREPARE_OPTIONS);
    expect(resolvePrepareOptions({ tagVersionPrefix: 'v' })).toEqual({
      ...DEFAULT_PREPARE_OPTIONS,
      tagVersionPrefix: 'v',
    });
  });

  it('has the documented defaults', () => {
    expect(DEFAULT_PREPARE_OPTIONS).toEqual({
      dryRun: false,
      prereleaseMode: false,
      prereleaseId: 'alpha',
      bumpUnchanged: false,
      addBuildMetadata: false,
      timestampVersions: false,
      appendSnapshot: false,
      generateChangelog: true,
      changelogFilename: 'CHANGELOG.md',
      generateReleaseNotes: true,
      releaseNotesFilename: 'RELEASE.md',
      tagVersionPrefix: '',
      stripModulePrefix: false,
      tagPrereleases: false,
    });
    expect(DEFAULT_FINALIZE_OPTIONS).toEqual({
      pushChanges: true,
      createTags: true,
      sequentialTagPush: false,
      commitReleaseNotes: false,
    });
  });

  it('drops options that belong to another stage', () => {
    const mixed = { tagVersionPrefix: 'v', pushChanges: false, stateFile: 's.json' };

    expect(resolvePrepareOptions(mixed)).not.toHaveProperty('pushChanges');
    expect(resolveFinalizeOptions(mixed, false)).not.toHaveProperty('tagVersionPrefix');
    expect(resolveResumeOptions(mixed)).toEqual({ dryRun: false, stateFile: 's.json' });
  });

  it("defaults finalize's dryRun to the prepared release's", () => {
    expect(resolveFinalizeOptions({}, true).dryRun).toBe(true);
    expect(resolveFinalizeOptions({}, false).dryRun).toBe(false);
    expect(resolveFinalizeOptions({ dryRun: true }, false).dryRun).toBe(true);
  });

  it('rejects a wrong type and names the field', () => {
    expect(() => resolvePrepareOptions({ prereleaseMode: 'yes' as never })).toThrow(
      /Invalid prepare options:[\s\S]*prereleaseMode/,
    );
    expect(() => resolveFinalizeOptions({ createTags: 1 as never }, false)).toThrow(
      /Invalid finalize options:[\s\S]*createTags/,
    );
  });

  it('rejects an empty filename instead of silently writing to ""', () => {
    expect(() => resolvePrepareOptions({ changelogFilename: '' })).toThrow(/changelogFilename/);
  });

  it('validates every release option, finalize ones included, up front', () => {
    expect(() => validateReleaseOptions({ createTags: 'yes' as never })).toThrow(
      /Invalid release options:[\s\S]*createTags/,
    );
  });

  it('rejects an empty repoRoot', () => {
    expect(() => new Versu({ repoRoot: '' })).toThrow(/Invalid Versu options:[\s\S]*repoRoot/);
  });
});
