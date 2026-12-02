import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_FINALIZE_OPTIONS, DEFAULT_PREPARE_OPTIONS } from '@versu/core';

/**
 * action.yml has to state its defaults for the Marketplace docs, so they are
 * the one copy of core's defaults outside core. Keep them in sync.
 */
describe('action.yml defaults', () => {
  /** Input name -> default, read from the `inputs:` block of action.yml. */
  const defaults = new Map<string, string>();
  let current: string | undefined;
  for (const line of fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8').split('\n')) {
    if (/^\S/.test(line)) current = undefined; // a new top-level key ends `inputs:`
    const input = /^  ([a-z-]+):\s*$/.exec(line);
    if (input) current = input[1];
    const value = /^    default:\s*'(.*)'\s*$/.exec(line);
    if (current && value) defaults.set(current, value[1]!);
  }

  const expected: Record<string, boolean | string> = {
    'dry-run': DEFAULT_PREPARE_OPTIONS.dryRun,
    'prerelease-mode': DEFAULT_PREPARE_OPTIONS.prereleaseMode,
    'prerelease-id': DEFAULT_PREPARE_OPTIONS.prereleaseId,
    'bump-unchanged': DEFAULT_PREPARE_OPTIONS.bumpUnchanged,
    'add-build-metadata': DEFAULT_PREPARE_OPTIONS.addBuildMetadata,
    'timestamp-versions': DEFAULT_PREPARE_OPTIONS.timestampVersions,
    'append-snapshot': DEFAULT_PREPARE_OPTIONS.appendSnapshot,
    'generate-changelog': DEFAULT_PREPARE_OPTIONS.generateChangelog,
    'changelog-filename': DEFAULT_PREPARE_OPTIONS.changelogFilename,
    'generate-release-notes': DEFAULT_PREPARE_OPTIONS.generateReleaseNotes,
    'release-notes-filename': DEFAULT_PREPARE_OPTIONS.releaseNotesFilename,
    'tag-version-prefix': DEFAULT_PREPARE_OPTIONS.tagVersionPrefix,
    'strip-module-prefix': DEFAULT_PREPARE_OPTIONS.stripModulePrefix,
    'tag-prereleases': DEFAULT_PREPARE_OPTIONS.tagPrereleases,
    'push-changes': DEFAULT_FINALIZE_OPTIONS.pushChanges,
    'create-tags': DEFAULT_FINALIZE_OPTIONS.createTags,
    'commit-release-notes': DEFAULT_FINALIZE_OPTIONS.commitReleaseNotes,
  };

  it.each(Object.entries(expected))('%s defaults to %s', (input, value) => {
    expect(defaults.get(input)).toBe(String(value));
  });
});
