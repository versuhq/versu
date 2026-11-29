import path from "path";
import { DefaultPluginLoader } from "../plugins/plugin-loader.js";
import { ReleasePreparer } from "./release-preparer.js";
import { ReleaseResumer } from "./release-resumer.js";
import { ConfigurationLoader } from "./configuration-loader.js";
import { configValidator } from "../config/schema.js";
import { ProjectLoader } from "./project-loader.js";
import { PreparedRelease } from "./prepared-release.js";
import {
  FinalizeOptions,
  PrepareOptions,
  ReleaseOptions,
  ResumeOptions,
  VersuOptions,
  resolvePrepareOptions,
  resolveResumeOptions,
  resolveVersuOptions,
  validateReleaseOptions,
} from "./release-options.js";
import { ReleaseResult, preparedResultOf } from "./release-result.js";
import { pluginContractValidator } from "../plugins/schema.js";

/**
 * Entry point for releasing a repository.
 *
 * ```ts
 * const versu = new Versu({ repoRoot: "." });
 *
 * // One shot
 * await versu.release({ tagVersionPrefix: "v" });
 *
 * // Two stages: run your own steps in between
 * const prepared = await versu.prepare({ tagVersionPrefix: "v" });
 * await regenerateSources(prepared.changedModules);
 * await prepared.finalize();
 *
 * // Second stage in another process
 * await (await versu.resume()).finalize();
 * ```
 *
 * A `Versu` holds the repository and the plugins it has loaded for it; each
 * call is an independent release.
 */
export class Versu {
  /**
   * Shared by this Versu's releases. Its plugin loader keeps the plugins
   * loaded for this repository, so later releases don't load them again.
   */
  private readonly projectLoader: ProjectLoader;

  constructor(options: VersuOptions) {
    const repoRoot = path.resolve(resolveVersuOptions(options).repoRoot);

    // The one place the release machinery is wired together.
    const configurationLoader = new ConfigurationLoader(configValidator);
    this.projectLoader = new ProjectLoader(
      repoRoot,
      configurationLoader,
      new DefaultPluginLoader(pluginContractValidator),
    );
  }

  /**
   * Prepares and finalizes a release in one go, with nothing in between.
   * The release state stays in memory; no state file is written.
   */
  async release(options: ReleaseOptions = {}): Promise<ReleaseResult> {
    validateReleaseOptions(options);
    // Each stage then parses the options and keeps only its own keys.
    const prepared = await new ReleasePreparer(this.projectLoader).prepare(
      resolvePrepareOptions(options),
      false,
    );
    return prepared.finalize(options);
  }

  /**
   * First stage of a two-stage release: computes versions, writes version
   * files, changelogs and release notes, and saves the release state.
   * Performs no git operations. Call {@link PreparedRelease.finalize} on the
   * result to commit, push and tag.
   */
  async prepare(options: PrepareOptions = {}): Promise<PreparedRelease> {
    return new ReleasePreparer(this.projectLoader).prepare(
      resolvePrepareOptions(options),
      true,
    );
  }

  /**
   * Picks up a release saved by an earlier {@link prepare} (usually in
   * another process) from the state file, so it can be finalized.
   *
   * @throws {Error} If no release state exists (in dry-run mode, returns an
   *                 empty release whose `finalize()` does nothing instead).
   */
  async resume(options: ResumeOptions = {}): Promise<PreparedRelease> {
    return new ReleaseResumer(this.projectLoader).resume(
      resolveResumeOptions(options),
    );
  }
}

/**
 * Options for one release stage, as the CLI's `run` subcommands and the
 * GitHub Action's `mode` input run it. Each mode carries exactly the options
 * its stage uses:
 * - `full`: {@link Versu.release}, with {@link ReleaseOptions}.
 * - `prepare`: {@link Versu.prepare}, with {@link PrepareOptions}; writes files
 *   and saves the release state.
 * - `finalize`: {@link Versu.resume} with {@link ResumeOptions}, then
 *   {@link PreparedRelease.finalize} with {@link FinalizeOptions}; `dryRun`
 *   applies to both.
 */
export type ReleaseStageOptions =
  | ({ readonly mode: "full" } & VersuOptions & ReleaseOptions)
  | ({ readonly mode: "prepare" } & VersuOptions & PrepareOptions)
  | ({ readonly mode: "finalize" } & VersuOptions &
      ResumeOptions &
      FinalizeOptions);

/** The release stages: `full`, `prepare` and `finalize`. */
export type ReleaseMode = ReleaseStageOptions["mode"];

export const RELEASE_MODES: ReadonlyArray<ReleaseMode> = [
  "full",
  "prepare",
  "finalize",
];

/**
 * Runs one release stage. The CLI's `run full`, `run prepare` and
 * `run finalize` commands and the GitHub Action's `mode` input all go through it.
 *
 * @returns The stage's result (`createdTags` is empty for `prepare`) and,
 *          for `prepare`, where the release state was saved.
 */
export async function runReleaseStage(
  options: ReleaseStageOptions,
): Promise<{ result: ReleaseResult; stateFile: string | null }> {
  const versu = new Versu({ repoRoot: options.repoRoot });

  // Each stage parses its options and drops keys it doesn't use (`mode`, `repoRoot`).
  switch (options.mode) {
    case "full":
      return { result: await versu.release(options), stateFile: null };
    case "prepare": {
      const prepared = await versu.prepare(options);
      return {
        result: preparedResultOf(prepared.state),
        stateFile: prepared.stateFile,
      };
    }
    case "finalize": {
      const prepared = await versu.resume(options);
      return { result: await prepared.finalize(options), stateFile: null };
    }
  }
}
