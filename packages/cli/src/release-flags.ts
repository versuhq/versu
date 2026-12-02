import { Args, Command, Flags, Interfaces } from "@oclif/core";
import {
  DEFAULT_FINALIZE_OPTIONS,
  DEFAULT_PREPARE_OPTIONS,
  FinalizeOptions,
  PrepareOptions,
  initLogger,
  logBanner,
  logger,
} from "@versu/core";
import { OclifLogger } from "./logger.js";

/*
 * Flags for the `run` subcommands, grouped like core's options so each
 * subcommand accepts only what its stage uses. Defaults come from core.
 */

export const repositoryRootArgs = {
  repositoryRoot: Args.directory({
    required: false,
    description: "Path to the repository root",
    default: ".",
  }),
};

export const dryRunFlags = {
  "dry-run": Flags.boolean({
    description: "Run without writing or pushing changes",
    default: DEFAULT_PREPARE_OPTIONS.dryRun,
  }),
};

export const stateFileFlags = {
  "state-file": Flags.string({
    description:
      "Release state file shared by prepare and finalize (default: <git dir>/versu/release-state.json)",
    required: false,
  }),
};

/** Flags that decide what prepare computes and writes. */
export const prepareFlags = {
  adapter: Flags.string({
    description:
      "Language adapter (e.g., gradle). Auto-detected if not provided",
    required: false,
  }),
  "from-ref": Flags.string({
    description:
      "Git reference to compare from (e.g., previous tag or commit SHA)",
    required: false,
  }),
  provider: Flags.string({
    description: "Version control provider (e.g., github, gitlab)",
    required: false,
  }),
  "prerelease-mode": Flags.boolean({
    description: "Generate pre-release versions instead of final versions",
    default: DEFAULT_PREPARE_OPTIONS.prereleaseMode,
  }),
  "prerelease-id": Flags.string({
    description: "Pre-release identifier (e.g., alpha, beta, rc)",
    default: DEFAULT_PREPARE_OPTIONS.prereleaseId,
  }),
  "bump-unchanged": Flags.boolean({
    description:
      "In prerelease mode, bump modules even when no changes are detected",
    default: DEFAULT_PREPARE_OPTIONS.bumpUnchanged,
  }),
  "add-build-metadata": Flags.boolean({
    description:
      "Add build metadata with short SHA to the versions that change",
    default: DEFAULT_PREPARE_OPTIONS.addBuildMetadata,
  }),
  "timestamp-versions": Flags.boolean({
    description:
      "Use timestamp-based prerelease identifiers (requires prerelease-mode)",
    default: DEFAULT_PREPARE_OPTIONS.timestampVersions,
  }),
  "append-snapshot": Flags.boolean({
    description: "Add -SNAPSHOT suffix to all versions if supported by adapter",
    default: DEFAULT_PREPARE_OPTIONS.appendSnapshot,
  }),
  "generate-changelog": Flags.boolean({
    description: "Generate or update changelog files for changed modules",
    default: DEFAULT_PREPARE_OPTIONS.generateChangelog,
    allowNo: true,
  }),
  "changelog-filename": Flags.string({
    description: "Filename for generated changelog",
    default: DEFAULT_PREPARE_OPTIONS.changelogFilename,
  }),
  "generate-release-notes": Flags.boolean({
    description: "Generate release notes summarizing all changes",
    default: DEFAULT_PREPARE_OPTIONS.generateReleaseNotes,
    allowNo: true,
  }),
  "release-notes-filename": Flags.string({
    description: "Filename for generated release notes",
    default: DEFAULT_PREPARE_OPTIONS.releaseNotesFilename,
  }),
  "tag-version-prefix": Flags.string({
    description: "Prefix to add on tag versions (e.g., 'v')",
    required: false,
    default: DEFAULT_PREPARE_OPTIONS.tagVersionPrefix,
  }),
  "strip-module-prefix": Flags.boolean({
    description:
      "Strip module name from tag, when the project has a single module",
    default: DEFAULT_PREPARE_OPTIONS.stripModulePrefix,
  }),
  "tag-prereleases": Flags.boolean({
    description:
      "Tag pre-release versions too (e.g., 1.2.0-rc.1). -SNAPSHOT versions are never tagged",
    default: DEFAULT_PREPARE_OPTIONS.tagPrereleases,
  }),
};

/** Flags that decide how finalize commits, pushes and tags. */
export const finalizeFlags = {
  "push-changes": Flags.boolean({
    description: "Commit and push version changes and changelogs to remote",
    default: DEFAULT_FINALIZE_OPTIONS.pushChanges,
    allowNo: true,
  }),
  "create-tags": Flags.boolean({
    description: "Create git tags for new versions",
    default: DEFAULT_FINALIZE_OPTIONS.createTags,
    allowNo: true,
  }),
  "sequential-tag-push": Flags.boolean({
    description:
      "Push tags sequentially instead of all at once (useful for large repositories or certain CI environments)",
    default: DEFAULT_FINALIZE_OPTIONS.sequentialTagPush,
  }),
  "commit-release-notes": Flags.boolean({
    description: "Include release notes in the commit when pushing changes",
    default: DEFAULT_FINALIZE_OPTIONS.commitReleaseNotes,
  }),
};

type PrepareFlagValues = Interfaces.InferredFlags<typeof prepareFlags>;
type FinalizeFlagValues = Interfaces.InferredFlags<typeof finalizeFlags>;

/** Maps the prepare flags onto core's prepare options. */
export function toPrepareOptions(
  flags: PrepareFlagValues,
): Omit<PrepareOptions, "dryRun" | "stateFile"> {
  return {
    adapter: flags.adapter,
    fromRef: flags["from-ref"],
    provider: flags.provider,
    prereleaseMode: flags["prerelease-mode"],
    prereleaseId: flags["prerelease-id"],
    bumpUnchanged: flags["bump-unchanged"],
    addBuildMetadata: flags["add-build-metadata"],
    timestampVersions: flags["timestamp-versions"],
    appendSnapshot: flags["append-snapshot"],
    generateChangelog: flags["generate-changelog"],
    changelogFilename: flags["changelog-filename"],
    generateReleaseNotes: flags["generate-release-notes"],
    releaseNotesFilename: flags["release-notes-filename"],
    tagVersionPrefix: flags["tag-version-prefix"],
    stripModulePrefix: flags["strip-module-prefix"],
    tagPrereleases: flags["tag-prereleases"],
  };
}

/** Maps the finalize flags onto core's finalize options. */
export function toFinalizeOptions(
  flags: FinalizeFlagValues,
): Omit<FinalizeOptions, "dryRun"> {
  return {
    pushChanges: flags["push-changes"],
    createTags: flags["create-tags"],
    sequentialTagPush: flags["sequential-tag-push"],
    commitReleaseNotes: flags["commit-release-notes"],
  };
}

/**
 * Runs a release subcommand with Versu's logger routed through oclif,
 * reporting a failure the way every Versu command does.
 */
export async function runReleaseCommand(
  command: Command,
  release: () => Promise<unknown>,
): Promise<void> {
  initLogger(new OclifLogger(command));
  logBanner();

  try {
    await release();
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error("Command failed", { error: errorMessage });
  }
}
