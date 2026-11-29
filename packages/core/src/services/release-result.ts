import { Module } from "../adapters/project-information.js";
import { ChangesRendererResult } from "./changes-renderer.js";
import { CreatedTagResult } from "./git-operations.js";
import { ModuleChangeResult } from "./version-applier.js";
import type { ReleaseState } from "./release-state.js";

/**
 * What preparing a release computed and wrote: the new versions, changelogs
 * and release notes. Everything a release produces except its tags, which
 * only exist once it is finalized.
 */
export type PreparedContent = {
  /** Whether any module version was updated. */
  readonly bumped: boolean;
  /** All modules discovered in the repository. */
  readonly discoveredModules: Array<Module>;
  /** Modules whose version changed. */
  readonly changedModules: Array<ModuleChangeResult>;
  /** Paths of the generated changelog files. */
  readonly changelogPaths: ChangesRendererResult[];
  /** Paths of the generated release notes files. */
  readonly releaseNotesPaths: ChangesRendererResult[];
};

/**
 * Outcome of a release (`Versu.release()` or `PreparedRelease.finalize()`):
 * the prepared content plus the tags created for it.
 */
export type ReleaseResult = PreparedContent & {
  /** Git tags created for the new versions. */
  readonly createdTags: CreatedTagResult[];
};

/**
 * The result-facing part of a release state: its {@link PreparedContent},
 * without the state's internal fields (headSha, adapter, settings, ...).
 */
export function preparedContentOf(state: ReleaseState): PreparedContent {
  return {
    bumped: state.bumped,
    discoveredModules: state.discoveredModules,
    changedModules: state.changedModules,
    changelogPaths: state.changelogPaths,
    releaseNotesPaths: state.releaseNotesPaths,
  };
}

/**
 * The result of a release that has been prepared but not finalized: its
 * {@link PreparedContent}, with no tags yet.
 */
export function preparedResultOf(state: ReleaseState): ReleaseResult {
  return { ...preparedContentOf(state), createdTags: [] };
}
