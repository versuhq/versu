import { logger } from "../utils/logger.js";
import type { ReleaseResult } from "./release-result.js";

/** Logs the outcome of a release stage (prepare, finalize, or a full run). */
export function logRunSummary(result: ReleaseResult): void {
  if (result.bumped) {
    logger.info("Modules version updated", {
      modules: result.changedModules.map((module) => ({
        id: module.id,
        from: module.from,
        to: module.to,
      })),
    });

    if (result.createdTags.length > 0) {
      logger.info("Tags created", { tags: result.createdTags });
    }

    if (result.changelogPaths.length > 0) {
      logger.info("Changelog files generated", {
        paths: result.changelogPaths,
      });
    }

    if (result.releaseNotesPaths.length > 0) {
      logger.info("Release notes files generated", {
        paths: result.releaseNotesPaths,
      });
    }
  } else {
    logger.info("All versions up to date");
  }

  logger.info("Completed successfully");
}
