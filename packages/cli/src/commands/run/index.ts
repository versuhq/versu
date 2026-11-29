import Full from "./full.js";

/** `versu run` with no subcommand: the same as `versu run full`. */
export default class Run extends Full {
  static override description = `${Full.description}. Same as \`run full\`; see also \`run prepare\` and \`run finalize\``;

  static override examples = Full.examples;
}
