import { Command } from "@oclif/core";
import { runReleaseStage } from "@versu/core";
import {
  dryRunFlags,
  prepareFlags,
  repositoryRootArgs,
  runReleaseCommand,
  stateFileFlags,
  toPrepareOptions,
} from "../../release-flags.js";

export default class Prepare extends Command {
  static override description =
    "First stage of a two-stage release: write the new versions, changelogs and release notes and save the release state, without any git operations";

  static override examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --tag-version-prefix v",
    "<%= config.bin %> <%= command.id %> && npm run codegen && <%= config.bin %> run finalize",
  ];

  static override args = repositoryRootArgs;

  static override flags = {
    ...dryRunFlags,
    ...stateFileFlags,
    ...prepareFlags,
  };

  async run(): Promise<void> {
    const { flags, args } = await this.parse(Prepare);

    await runReleaseCommand(this, () =>
      runReleaseStage({
        mode: "prepare",
        repoRoot: args.repositoryRoot,
        dryRun: flags["dry-run"],
        stateFile: flags["state-file"],
        ...toPrepareOptions(flags),
      }),
    );
  }
}
