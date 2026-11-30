import { heading, segments } from "conventional-changelog-writer";
import type { ChangesTemplateContext } from "../types.js";
import {
  changelogFooter,
  changelogHeader,
  commitGroups,
  moduleReleases,
} from "./shared.js";

/** Renders the root changelog entry of a multi-module project. */
export function mainRootTemplate(context: ChangesTemplateContext): string {
  return segments(
    changelogHeader(context),
    heading(2, context.date),
    moduleReleases(context, true),
    heading(2, "📝 Other Changes"),
    commitGroups(context, 4),
    changelogFooter(context),
  );
}
