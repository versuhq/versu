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

  /**
   * Runs `workflow_dispatch` on a workflow file of this repository, at `ref`.
   * The workflow must declare every input passed.
   */
  async dispatchWorkflow(params: {
    workflow: string;
    ref: string;
    inputs?: Record<string, string>;
  }): Promise<void> {
    await this.octokit.rest.actions.createWorkflowDispatch({
      ...this.context.repo,
      workflow_id: params.workflow,
      ref: params.ref,
      inputs: params.inputs,
    });
  }
}

export type PostReleaseOptions = {
  readonly repoRoot: string;
  /** Create a GitHub release for each created tag. */
  readonly createReleases: boolean;
  /** Module names that get no GitHub release. */
  readonly excludeFromRelease: ReadonlyArray<string>;
  /**
   * Workflow file to dispatch once per release, at its first tag (all tags of
   * a release are on the same release commit), with the modules to publish
   * as its `modules` input.
   */
  readonly publishWorkflow?: string;
  /** Module names that are not published. */
  readonly excludeFromPublish: ReadonlyArray<string>;
  /** Only log what would be done, for the tags the release would create. */
  readonly dryRun: boolean;
};

export type CreatedRelease = {
  readonly moduleId: string;
  readonly tag: string;
  readonly url: string;
};

/** A released module to publish, as the publish workflow's `modules` input lists it. */
export type PublishedModule = {
  readonly name: string;
  readonly version: string;
  readonly tag: string;
};

export type DispatchedWorkflow = {
  readonly workflow: string;
  /** The tag the workflow was dispatched at. */
  readonly ref: string;
  /** The modules it was asked to publish, dependencies first. */
  readonly modules: PublishedModule[];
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
   * Creates the GitHub releases for the tags a release created, then
   * dispatches the publish workflow once for the whole release, with the
   * modules to publish in the release's order (dependencies first). Every
   * step is attempted: a failure is recorded in `failures` and the rest still
   * run, since the tags are already pushed.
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
    }

    // Once per release: all its tags are on the same release commit, so the
    // first one checks out the whole release.
    const [firstTag] = tags;
    if (options.publishWorkflow !== undefined && firstTag) {
      const workflow = options.publishWorkflow;
      const ref = firstTag.tag;
      const modules = modulesToPublish(result, tags, options.excludeFromPublish);
      const names = modules.map((module) => module.name);

      if (modules.length === 0) {
        logger.info(
          dryRun
            ? "Would not dispatch the publish workflow, no module to publish"
            : "Not dispatching the publish workflow, no module to publish",
          { workflow },
        );
      } else if (dryRun) {
        logger.info("Would dispatch publish workflow", { workflow, ref, modules: names });
      } else {
        try {
          await this.client.dispatchWorkflow({
            workflow,
            ref,
            inputs: { modules: JSON.stringify(modules) },
          });
          dispatchedWorkflows.push({ workflow, ref, modules });
          logger.info("Publish workflow dispatched", { workflow, ref, modules: names });
        } catch (error) {
          failures.push(`Dispatching ${workflow} at ${ref}: ${reasonOf(error)}`);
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

/**
 * The released modules to publish, in the release's order (core orders a
 * release's modules by dependency), minus the excluded ones.
 */
function modulesToPublish(
  result: ReleaseResult,
  tags: ReadonlyArray<{ moduleId: string; tag: string }>,
  excluded: ReadonlyArray<string>,
): PublishedModule[] {
  return tags.flatMap(({ moduleId, tag }) => {
    const change = result.changedModules.find((module) => module.id === moduleId);
    return change && !excluded.includes(change.name)
      ? [{ name: change.name, version: change.to, tag }]
      : [];
  });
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
