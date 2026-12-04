import * as fs from 'fs';
import * as path from 'path';
import * as core from '@actions/core';
import * as github from '@actions/github';
import {
  FinalizeOptions,
  PrepareOptions,
  ReleaseMode,
  ReleaseStageOptions,
  RELEASE_MODES,
  runReleaseStage,
  initLogger,
  logBanner,
  logger,
} from '@versu/core';
import { ActionsLogger } from './utils/logger.js';
import {
  parseBooleanInput,
  parseBooleanInputWithDefault,
  parseListInput,
  parseRequiredStringInput,
  parseStringInput,
  parseStringInputWithDefault,
} from './utils/actions.js';
import { VERSION, PACKAGE_NAME } from './utils/version.js';
import { githubContext } from './github/github-context.js';
import {
  PostReleaseOptions,
  GitHubClient,
  PostReleaseRunner,
  validateReleaseName,
} from './github/post-release.js';

/**
 * Main entry point for Versu GitHub Action
 */
export async function run(): Promise<void> {
  try {
    initLogger(new ActionsLogger());
    logBanner();
    
    logger.info("Starting action", { package: PACKAGE_NAME, version: VERSION });    
    
    // working-directory is relative to the workspace (GitHub Actions sets GITHUB_WORKSPACE)
    const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
    const repoRoot = path.resolve(workspace, parseStringInputWithDefault('working-directory', '.'));
    if (!fs.statSync(repoRoot, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`working-directory "${repoRoot}" is not a directory`);
    }
    
    // Empty inputs count as "not set", so core's defaults apply.
    const mode = (parseStringInput('mode') ?? 'full') as ReleaseMode;

    if (!RELEASE_MODES.includes(mode)) {
      throw new Error(
        `Invalid mode "${mode}". Expected one of: ${RELEASE_MODES.join(', ')}`,
      );
    }

    let fromRef: string | undefined;
    if (githubContext.isPullRequest()) {
      const {baseSha} = githubContext.getPullRequestInformation();
      fromRef = baseSha;
    }

    const dryRun = parseBooleanInputWithDefault('dry-run', false);
    const stateFile = parseStringInput('state-file');

    const prepareInputs: Omit<PrepareOptions, 'dryRun' | 'stateFile'> = {
      adapter: parseStringInput('adapter'),
      fromRef,
      provider: 'github',
      prereleaseMode: parseBooleanInput('prerelease-mode'),
      prereleaseId: parseStringInput('prerelease-id'),
      bumpUnchanged: parseBooleanInput('bump-unchanged'),
      addBuildMetadata: parseBooleanInput('add-build-metadata'),
      timestampVersions: parseBooleanInput('timestamp-versions'),
      appendSnapshot: parseBooleanInput('append-snapshot'),
      generateChangelog: parseBooleanInput('generate-changelog'),
      changelogFilename: parseStringInput('changelog-filename'),
      generateReleaseNotes: parseBooleanInput('generate-release-notes'),
      releaseNotesFilename: parseStringInput('release-notes-filename'),
      // Empty means "no prefix", which is also the default
      tagVersionPrefix: parseStringInputWithDefault('tag-version-prefix', ''),
      stripModulePrefix: parseBooleanInput('strip-module-prefix'),
      tagPrereleases: parseBooleanInput('tag-prereleases'),
    };

    const finalizeInputs: Omit<FinalizeOptions, 'dryRun'> = {
      pushChanges: parseBooleanInput('push-changes'),
      createTags: parseBooleanInput('create-tags'),
      commitReleaseNotes: parseBooleanInput('commit-release-notes'),
      // Always push tags one by one in GitHub Actions
      // to avoid issues with large repositories or CI environments
      sequentialTagPush: true,
    };

    // GitHub releases only follow the stages that tag, full and finalize.
    // Their inputs are read before the release, so a bad release-name fails
    // the run before anything is pushed.
    const postRelease: PostReleaseOptions | undefined =
      mode === 'prepare' ? undefined : parsePostReleaseInputs(repoRoot, dryRun);

    // Each mode gets only its own stage's inputs; the rest are ignored.
    const options: ReleaseStageOptions =
      mode === 'prepare'
        ? { mode, repoRoot, dryRun, stateFile, ...prepareInputs }
        : mode === 'finalize'
          ? { mode, repoRoot, dryRun, stateFile, ...finalizeInputs }
          : { mode, repoRoot, dryRun, ...prepareInputs, ...finalizeInputs };

    // Run the requested release stage
    const { result, stateFile: savedStateFile } =
      await runReleaseStage(options);

    // Set outputs
    core.setOutput('bumped', result.bumped.toString());
    core.setOutput('discovered-modules', JSON.stringify(result.discoveredModules));
    core.setOutput('changed-modules', JSON.stringify(result.changedModules));
    core.setOutput('created-tags', JSON.stringify(result.createdTags));
    core.setOutput('changelog-paths', JSON.stringify(result.changelogPaths));
    core.setOutput('release-notes-paths', JSON.stringify(result.releaseNotesPaths));
    
    if (savedStateFile) {
      core.setOutput('state-file', savedStateFile);
    }

    // Prepare creates no tags, so it has no GitHub releases.
    if (!postRelease) {
      return;
    }

    const token = parseRequiredStringInput(
      'github-token',
      () => 'The github-token input is required to create GitHub releases'
    );

    const postReleaseRunner = new PostReleaseRunner(
      new GitHubClient(github.getOctokit(token), githubContext),
    );

    const { createdReleases, failures } = await postReleaseRunner.run(
      result,
      postRelease,
    );

    core.setOutput('created-releases', JSON.stringify(createdReleases));

    if (failures.length > 0) {
      throw new Error(
        `The release was tagged and pushed, but ${failures.length} GitHub release(s) failed:\n- ${failures.join('\n- ')}`,
      );
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    core.setFailed(`Action failed: ${errorMessage}`);
    
    if (error instanceof Error && error.stack) {
      logger.debug("Stack trace", { stack: error.stack });
    }
  }
}

/**
 * Reads the GitHub release inputs. With create-releases on, also checks the
 * release-name template.
 */
function parsePostReleaseInputs(
  repoRoot: string,
  dryRun: boolean,
): PostReleaseOptions {
  const createReleases = parseBooleanInputWithDefault('create-releases', false);
  const releaseName = parseStringInputWithDefault('release-name', '{tag}');
  if (createReleases) {
    validateReleaseName(releaseName);
  }
  return {
    repoRoot,
    createReleases,
    excludeFromRelease: parseListInput('exclude-from-release'),
    draftReleases: parseBooleanInputWithDefault('draft-releases', false),
    releaseName,
    dryRun,
  };
}
