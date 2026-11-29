import path from "path";
import { logger } from "../utils/logger.js";
import type { VersuConfigWithDefaults } from "../config/types.js";
import { createAdapterIdentifierRegistry } from "../factories/adapter-identifier-registry.js";
import { createModuleSystemFactory } from "../factories/module-system-factory.js";
import manualPlugin from "../plugins/manual/index.js";
import type { PluginLoader } from "../plugins/types.js";
import { AdapterMetadata } from "./adapter-identifier.js";
import { AdapterMetadataProvider } from "./adapter-metadata-provider.js";
import { ConfigurationLoader } from "./configuration-loader.js";
import { ModuleDetector } from "./module-detector.js";
import { ModuleSystemFactory } from "./module-system-factory.js";
import { getProjectInformationPath } from "./project-information.js";

/** A repository's configuration, plugins and adapter, ready to use. */
export type LoadedProject = {
  readonly config: VersuConfigWithDefaults;
  readonly adapter: AdapterMetadata;
  readonly moduleSystemFactory: ModuleSystemFactory;
  /** Reads the modules and their current versions from the build files. */
  readonly detector: ModuleDetector;
};

/**
 * Loads what both preparing a release and finalize's version check need: the
 * configuration, the plugins, the adapter and its module detector.
 */
export class ProjectLoader {
  /** Where the Versu configuration lives: `<repoRoot>/.versu`. */
  readonly configDirectory: string;

  /**
   * @param repoRoot - Absolute repository root.
   * @param configurationLoader - Loads and validates the Versu configuration.
   * @param pluginLoader - Loads the plugins the configuration asks for.
   */
  constructor(
    /** Absolute repository root. */
    readonly repoRoot: string,
    private readonly configurationLoader: ConfigurationLoader,
    private readonly pluginLoader: PluginLoader,
  ) {
    this.configDirectory = path.join(repoRoot, ".versu");
  }

  /** @param adapter - Adapter to use; auto-detected when omitted. */
  async load(adapter?: string): Promise<LoadedProject> {
    logger.startGroup("Loading configuration");

    const config = await this.configurationLoader.load(this.configDirectory);

    logger.endGroup();

    logger.startGroup("Loading plugins and resolving adapter");

    await this.pluginLoader.loadByName(config.plugins);
    await this.pluginLoader.loadDirect([manualPlugin]);

    const plugins = this.pluginLoader.plugins;

    const adapterIdentifierRegistry = await createAdapterIdentifierRegistry(
      plugins,
      this.configDirectory,
    );

    const resolvedAdapter = await new AdapterMetadataProvider(
      adapterIdentifierRegistry,
      { repoRoot: this.repoRoot, adapter },
    ).getMetadata();

    const moduleSystemFactory = await createModuleSystemFactory(
      resolvedAdapter.id,
      plugins.flatMap((plugin) => plugin.adapters),
      this.repoRoot,
      this.configDirectory,
    );

    const detector = await moduleSystemFactory.createDetector(
      getProjectInformationPath(this.configDirectory),
    );

    logger.endGroup();

    return {
      config,
      adapter: resolvedAdapter,
      moduleSystemFactory,
      detector,
    };
  }
}
