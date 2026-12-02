import { logger } from "../utils/logger.js";
import { ModuleChangeResult } from "./version-applier.js";
import {
  addChangedFiles,
  commitChanges,
  pushCommits,
  hasChangesToCommit,
  createTag,
  pushTags,
  pushTag,
  RELEASE_COMMIT_SUBJECT_PREFIX,
  RELEASE_COMMIT_TRAILER,
} from "../git/index.js";

/** Settings every git operation needs. */
export type GitOperationsOptions = {
  repoRoot: string;
  /** Log what would happen instead of changing anything. */
  dryRun: boolean;
};

/** Options for {@link GitOperations.commitAndPushChanges}. */
export type CommitOptions = {
  /** Commit and push at all. */
  pushChanges: boolean;
  /** Keep the release notes file in the commit. */
  commitReleaseNotes: boolean;
  releaseNotesFilename: string;
  /** Extra paths (relative to repoRoot) to leave out of the release commit. */
  excludePaths: string[];
};

/** Options for {@link GitOperations.createAndPushTags}. */
export type TagOptions = {
  createTags: boolean;
  /** Whether the release commit is pushed; tags are only created when it is. */
  pushChanges: boolean;
  sequentialTagPush: boolean;
};

export type CreatedTagResult = {
  moduleId: string;
  tag: string;
};

export class GitOperations {
  constructor(private readonly options: GitOperationsOptions) {}

  async commitAndPushChanges(
    moduleChangeResults: ModuleChangeResult[],
    options: CommitOptions,
  ): Promise<void> {
    if (!options.pushChanges) {
      logger.info("Push disabled, skipping commit and push");
      return;
    }

    if (this.options.dryRun) {
      const commitMessage = this.createCommitMessage(moduleChangeResults);
      logger.info("Dry run enabled, skipping commit and push", {
        message: commitMessage,
      });
      return;
    }

    logger.info("Committing and pushing changes");

    let committed = false;

    try {
      // Add all changed files to staging area
      const ignorePaths: string[] = [...options.excludePaths];

      if (!options.commitReleaseNotes) {
        logger.info("Skipping commit of release notes", {
          filename: options.releaseNotesFilename,
        });

        // Add both root and recursive variants so git pathspec exclusions
        // cover RELEASE.md in repository root and any subdirectories.
        ignorePaths.push(options.releaseNotesFilename);
        ignorePaths.push(`**/${options.releaseNotesFilename}`);
      }

      await addChangedFiles({ cwd: this.options.repoRoot }, ignorePaths);

      // Check if there are any changes to commit
      const hasChanges = await hasChangesToCommit({
        cwd: this.options.repoRoot,
      });

      if (hasChanges) {
        // Create commit message
        const commitMessage = this.createCommitMessage(moduleChangeResults);

        // Commit changes
        await commitChanges(commitMessage, { cwd: this.options.repoRoot });

        committed = true;

        logger.info("Changes committed", { message: commitMessage });

        // Push commits to remote
        await pushCommits({ cwd: this.options.repoRoot });
        logger.info("Commits pushed to remote");
      } else {
        logger.info("Nothing staged for commit");
      }
    } catch (error) {
      // Throw rather than warn, so the caller stops before tagging: tags
      // after a failed commit or push would land on the wrong commit, or on
      // a commit the remote doesn't have.
      const reason = error instanceof Error ? error.message : String(error);
      const message = committed
        ? "The release commit was created locally but could not be pushed. " +
          "Fix the problem and push it, or undo it with `git reset --soft HEAD~1`."
        : "The release commit could not be created.";
      throw new Error(`${message} Cause: ${reason}`, { cause: error });
    }
  }

  async createAndPushTags(
    moduleChangeResults: ModuleChangeResult[],
    options: TagOptions,
  ): Promise<CreatedTagResult[]> {
    const createdTags: CreatedTagResult[] = [];

    if (!options.createTags) {
      logger.info("Tag creation disabled, skipping tag creation and push");
      return createdTags;
    }

    // Only changes with a tag name get tagged. Prepare sets one for release
    // versions, and for pre-release versions (`-beta.0`) when tagPrereleases
    // is on. `-SNAPSHOT` versions never get one.
    const releases = moduleChangeResults.flatMap((change) =>
      change.declaredVersion && change.tagName
        ? [{ change, tag: change.tagName }]
        : [],
    );

    if (releases.length === 0) {
      logger.info("No release versions to tag");
      return createdTags;
    }

    const disabledBy = [
      this.options.dryRun && "dry-run",
      !options.pushChanges && "push-changes",
    ]
      .filter(Boolean)
      .join(", ");

    if (disabledBy) {
      logger.info("Tag push disabled, skipping tag creation and push", {
        disabledBy,
      });

      // Only log the tags: reporting them as created would point callers
      // (e.g. a workflow creating GitHub releases) at tags that don't exist.
      for (const { tag } of releases) {
        logger.info("Would create tag", { tag, disabledBy });
      }

      return createdTags;
    }

    for (const { change, tag } of releases) {
      const message = `Release ${change.name} v${change.to}`;

      await createTag(tag, message, { cwd: this.options.repoRoot });
      createdTags.push({ moduleId: change.id, tag });
      logger.debug("Tag created", { tag });
    }
    logger.info("Created tags", { count: createdTags.length });

    // Push tags
    logger.info("Pushing tags to remote", {
      tagCount: createdTags.length,
      sequential: options.sequentialTagPush,
    });

    if (options.sequentialTagPush) {
      for (const { tag } of createdTags) {
        await pushTag(tag, { cwd: this.options.repoRoot });
        logger.info("Tag pushed to remote", { tag });
      }
    } else {
      await pushTags({ cwd: this.options.repoRoot });
    }

    logger.info("Tags pushed to remote", { tagCount: createdTags.length });

    return createdTags;
  }

  /**
   * The release commit's message: a subject, and a trailer per released
   * module, which marks the commit as Versu's own so later runs don't count
   * it as a change.
   */
  private createCommitMessage(
    moduleChangeResults: ModuleChangeResult[],
  ): string {
    const singleChange =
      moduleChangeResults.length === 1 ? moduleChangeResults[0] : undefined;

    const subject = singleChange
      ? `${RELEASE_COMMIT_SUBJECT_PREFIX} ${singleChange.name} ${singleChange.to}`
      : `${RELEASE_COMMIT_SUBJECT_PREFIX} update ${moduleChangeResults.length} modules`;

    const trailers = moduleChangeResults.map(
      (change) => `${RELEASE_COMMIT_TRAILER}: ${change.name} ${change.to}`,
    );

    return `${subject}\n\n${trailers.join("\n")}`;
  }
}
