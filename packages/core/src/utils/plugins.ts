import * as path from "path";
import { exists } from "./file.js";

export async function getPluginPath(
  candidateRoots: string[],
  pluginName: string,
): Promise<string | undefined> {
  for (const root of candidateRoots) {
    const pluginPath = path.join(root, pluginName);
    if (await exists(pluginPath)) {
      return pluginPath;
    }
  }
}
