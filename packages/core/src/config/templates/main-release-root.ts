import { heading, segments } from "conventional-changelog-writer";
import type { ChangesTemplateContext } from "../types.js";
import { commitGroups, fullChangelog, moduleReleases } from "./shared.js";

/** Renders the root release notes of a multi-module project. */
export function mainReleaseRootTemplate(
  context: ChangesTemplateContext,
): string {
  return segments(
    heading(2, "What's changed"),
    moduleReleases(context, false),
    heading(2, "📝 Other Changes"),
    commitGroups(context, 4),
    fullChangelog(context),
    context.footerPartial(context),
  );
}
