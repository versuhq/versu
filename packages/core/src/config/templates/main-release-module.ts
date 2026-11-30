import { heading, segments } from "conventional-changelog-writer";
import type { ChangesTemplateContext } from "../types.js";
import { commitGroups, fullChangelog } from "./shared.js";

/** Renders a module's release notes. */
export function mainReleaseModuleTemplate(
  context: ChangesTemplateContext,
): string {
  return segments(
    heading(2, "What's changed"),
    commitGroups(context, 3),
    fullChangelog(context),
    context.footerPartial(context),
  );
}
