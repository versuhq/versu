import { promises as fs } from "fs";
import * as path from "path";
import type * as github from "@actions/github";
import { logger, type ReleaseResult } from "@versu/core";

/** An authenticated Octokit, as `getOctokit` from `@actions/github` returns it. */
export type Octokit = ReturnType<typeof github.getOctokit>;

/** The workflow run's context, as `@actions/github` exposes it. */
export type GitHubContext = typeof github.context;

/** The GitHub calls the post-release steps make, in the context's repository. */
export class GitHubClient {
  constructor(
    private readonly octokit: Octokit,
    private readonly context: GitHubContext,
  ) {}

  /** Creates a release for an existing tag; without a body, GitHub generates the notes. */
  async createRelease(params: {
    tag: string;
    body?: string;
  }): Promise<{ url: string }> {
    const { data } = await this.octokit.rest.repos.createRelease({
      ...this.context.repo,
      tag_name: params.tag,
      name: params.tag,
      body: params.body,
      generate_release_notes: params.body === undefined,
    });
    return { url: data.html_url };
  }

  /** Runs `workflow_dispatch` on a workflow file of this repository, at `ref`. */
  async dispatchWorkflow(params: { workflow: string; ref: string }): Promise<void> {
    await this.octokit.rest.actions.createWorkflowDispatch({
      ...this.context.repo,
      workflow_id: params.workflow,
      ref: params.ref,
    });
  }
}

export type PostReleaseOptions = {
  readonly repoRoot: string;
  /** Create a GitHub release for each created tag. */
  readonly createReleases: boolean;
  /** Module names that get no GitHub release. */
  readonly excludeFromRelease: ReadonlyArray<string>;
  /** Workflow file to dispatch once per created tag, at the tag's ref. */
  readonly publishWorkflow?: string;
  /** Only log what would be done, for the tags the release would create. */
  readonly dryRun: boolean;
};

export type CreatedRelease = {
  readonly moduleId: string;
  readonly tag: string;
  readonly url: string;
};

export type DispatchedWorkflow = {
  readonly moduleId: string;
  readonly tag: string;
  readonly workflow: string;
};

export type PostReleaseResult = {
  readonly createdReleases: CreatedRelease[];
  readonly dispatchedWorkflows: DispatchedWorkflow[];
  /** One line per release or dispatch that failed; empty when all succeeded. */
  readonly failures: string[];
};

/**
 * Runs the post-release steps for a release: GitHub releases and publish
 * workflow dispatches, as the options enable them.
 */
export class PostReleaseRunner {
  constructor(private readonly client: GitHubClient) {}

  /**
   * Creates the GitHub releases and dispatches the publish workflow for the
   * tags a release created. Every step is attempted: a failure is recorded in
   * `failures` and the rest still run, since the tags are already pushed.
   *
   * In a dry run, only logs what it would do. A dry run creates no tags, so
   * this goes by the tags it would have created, and returns empty results.
   */
  async run(
    result: ReleaseResult,
    options: PostReleaseOptions,
  ): Promise<PostReleaseResult> {
    const { dryRun } = options;
    const createdReleases: CreatedRelease[] = [];
    const dispatchedWorkflows: DispatchedWorkflow[] = [];
    const failures: string[] = [];

    if (!options.createReleases && options.publishWorkflow === undefined) {
      return { createdReleases, dispatchedWorkflows, failures };
    }

    const tags = tagsOf(result, dryRun);
    if (tags.length === 0) {
      logger.info(
        dryRun
          ? "No tags would be created; no GitHub releases or publish dispatches"
          : "No tags were created; no GitHub releases or publish dispatches",
      );
    }

    for (const { moduleId, tag } of tags) {
      const moduleName = moduleNameOf(result, moduleId);

      if (options.createReleases) {
        if (options.excludeFromRelease.includes(moduleName)) {
          logger.info(
            dryRun
              ? "Would skip GitHub release, module is excluded"
              : "Skipping GitHub release, module is excluded",
            { tag, module: moduleName },
          );
        } else if (dryRun) {
          logger.info("Would create GitHub release", { tag });
        } else {
          try {
            const body = await releaseNotesOf(result, moduleId, options.repoRoot);
            const { url } = await this.client.createRelease({ tag, body });
            createdReleases.push({ moduleId, tag, url });
            logger.info("GitHub release created", { tag, url });
          } catch (error) {
            failures.push(`GitHub release for ${tag}: ${reasonOf(error)}`);
          }
        }
      }

      if (options.publishWorkflow !== undefined) {
        const workflow = options.publishWorkflow;
        if (dryRun) {
          logger.info("Would dispatch publish workflow", { workflow, ref: tag });
        } else {
          try {
            await this.client.dispatchWorkflow({ workflow, ref: tag });
            dispatchedWorkflows.push({ moduleId, tag, workflow });
            logger.info("Publish workflow dispatched", { workflow, ref: tag });
          } catch (error) {
            failures.push(`Dispatching ${workflow} for ${tag}: ${reasonOf(error)}`);
          }
        }
      }
    }

    return { createdReleases, dispatchedWorkflows, failures };
  }
}

/**
 * The tags to act on: the ones the release created or, in a dry run, the
 * ones it would have created (by the same rule core uses to tag a module).
 */
function tagsOf(
  result: ReleaseResult,
  dryRun: boolean,
): ReadonlyArray<{ moduleId: string; tag: string }> {
  if (!dryRun) {
    return result.createdTags;
  }
  return result.changedModules.flatMap((change) =>
    change.declaredVersion && change.tagName
      ? [{ moduleId: change.id, tag: change.tagName }]
      : [],
  );
}

function moduleNameOf(result: ReleaseResult, moduleId: string): string {
  return (
    result.changedModules.find((change) => change.id === moduleId)?.name ??
    moduleId
  );
}

/** The module's release notes, or `undefined` when none were generated. */
async function releaseNotesOf(
  result: ReleaseResult,
  moduleId: string,
  repoRoot: string,
): Promise<string | undefined> {
  const notes = result.releaseNotesPaths.find(
    (entry) => entry.moduleId === moduleId,
  );
  return notes
    ? fs.readFile(path.resolve(repoRoot, notes.path), "utf8")
    : undefined;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
