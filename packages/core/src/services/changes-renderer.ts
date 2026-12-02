import { logger } from "../utils/logger.js";
import {
  generateChangesForModules,
  generateRootChanges,
} from "../changes/index.js";
import { ModuleChangeResult } from "./version-applier.js";
import { Commit } from "conventional-commits-parser";
import { ChangesConfig } from "../config/types.js";
import type { ModuleCommitInfo } from "./commit-analyzer.js";

export type ChangesRendererOptions = {
  render: boolean;
  repoRoot: string;
  dryRun: boolean;
  multiModule: boolean;
  filename: string;
  tagVersionPrefix: string;
  stripModulePrefix: boolean;
  config?: ChangesConfig;
  provider?: string;
};

export type ChangesRendererResult = {
  moduleId: string;
  path: string;
};

export class ChangesRenderer {
  constructor(private readonly options: ChangesRendererOptions) {}

  async render(
    moduleResults: ModuleChangeResult[],
    moduleCommits: Map<string, ModuleCommitInfo>,
  ): Promise<ChangesRendererResult[]> {
    if (!this.options.render) {
      logger.info("Rendering disabled, skipping");
      return [];
    }

    if (moduleResults.length === 0) {
      logger.info("No modules with declared versions, skipping rendering");
      return [];
    }

    if (moduleResults.length > 1 && !this.options.multiModule) {
      throw new Error(
        "Multi-module rendering disabled but multiple modules being processed",
      );
    }

    if (moduleResults.length > 1 && this.options.stripModulePrefix) {
      throw new Error(
        "Cannot strip module prefix when multiple modules are being processed",
      );
    }

    logger.info("Rendering changes");

    const getCommitsForModule = async (moduleId: string) =>
      changesOf(
        moduleResults.find((result) => result.id === moduleId),
        moduleCommits.get(moduleId),
      );

    // Generate individual module changes
    const renderedPaths = await generateChangesForModules(
      moduleResults,
      getCommitsForModule,
      this.options.repoRoot,
      this.options.dryRun,
      this.options.filename,
      this.options.multiModule,
      this.options.tagVersionPrefix,
      this.options.stripModulePrefix,
      this.options.config?.module,
      this.options.provider,
    );

    if (this.options.multiModule) {
      logger.info(
        "Multi-module changes generation enabled, generating root changes",
      );

      // Generate root changes
      const rootChangesPath = await generateRootChanges(
        moduleResults,
        getCommitsForModule,
        this.options.repoRoot,
        this.options.dryRun,
        this.options.filename,
        this.options.tagVersionPrefix,
        this.options.stripModulePrefix,
        this.options.config?.root,
        this.options.provider,
      );

      if (rootChangesPath) {
        renderedPaths.push(rootChangesPath);
      }
    }

    logger.info("Changes generation completed", {
      fileCount: renderedPaths.length,
    });

    return renderedPaths;
  }
}

/**
 * The commits a module's entry lists, and the tag its compare link starts
 * from. A tagged pre-release lists what's new since the previous tagged
 * pre-release (`v1.1.0-rc.0...v1.1.0-rc.1`), so its entries don't repeat
 * each other. Anything else lists everything since the last stable release,
 * so a stable release is complete for those who skipped its pre-releases.
 */
function changesOf(
  result: ModuleChangeResult | undefined,
  commitInfo: ModuleCommitInfo | undefined,
): { commits: Commit[]; lastTag: string | null } {
  if (!commitInfo) {
    return { commits: [], lastTag: null };
  }
  const taggedPrerelease = result?.tagName !== undefined && !result.isRelease;
  if (taggedPrerelease && commitInfo.sinceVersionTag) {
    return {
      commits: commitInfo.sinceVersionTag.commits,
      lastTag: commitInfo.sinceVersionTag.tag,
    };
  }
  return { commits: commitInfo.commits, lastTag: commitInfo.lastTag };
}
