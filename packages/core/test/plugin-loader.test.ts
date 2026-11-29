import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DefaultPluginLoader } from '../src/plugins/plugin-loader.js';
import { pluginContractValidator } from '../src/plugins/schema.js';
import manualPlugin from '../src/plugins/manual/index.js';
import { getCandidateRoots } from '../src/utils/node.js';
import { initLogger, type Logger } from '../src/utils/logger.js';

// Look for plugins only in the test's own node_modules folder.
vi.mock('../src/utils/node.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/node.js')>()),
  getCandidateRoots: vi.fn(),
}));

/** Writes an installed plugin package whose default export is `plugin`. */
function installPlugin(nodeModules: string, packageName: string, plugin: object): void {
  const dir = path.join(nodeModules, packageName);
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: packageName, type: 'module' }));
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), `export default ${JSON.stringify(plugin)};\n`);
}

const fakePlugin = (id: string) => ({
  id,
  name: `Plugin ${id}`,
  description: 'A test plugin',
  version: '1.0.0',
  authors: ['test'],
  adapters: [],
});

describe('DefaultPluginLoader', () => {
  let tmp: string;
  let nodeModules: string;
  let errors: string[];

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-plugins-'));
    nodeModules = path.join(tmp, 'node_modules');
    fs.mkdirSync(nodeModules);
    vi.mocked(getCandidateRoots).mockResolvedValue([nodeModules]);

    errors = [];
    const logger: Logger = {
      debug() {},
      info() {},
      warning() {},
      error: (message, context) => errors.push(`${String(message)} ${JSON.stringify(context ?? {})}`),
      child: () => logger,
      group: async (_name, fn) => fn(),
      startGroup() {},
      endGroup() {},
    };
    initLogger(logger);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const newLoader = () => new DefaultPluginLoader(pluginContractValidator);

  it('loads a plugin named in the configuration', async () => {
    installPlugin(nodeModules, '@versu/plugin-fake', fakePlugin('fake'));
    const loader = newLoader();

    await loader.loadByName(['@versu/plugin-fake']);

    expect(loader.plugins.map((p) => p.id)).toEqual(['fake']);
    expect(errors).toEqual([]);
  });

  it('discovers every installed plugin when none are named', async () => {
    installPlugin(nodeModules, '@versu/plugin-one', fakePlugin('one'));
    installPlugin(nodeModules, 'versu-plugin-two', fakePlugin('two'));
    installPlugin(nodeModules, 'unrelated-package', fakePlugin('unrelated'));
    const loader = newLoader();

    await loader.loadByName([]);

    expect(loader.plugins.map((p) => p.id).sort()).toEqual(['one', 'two']);
  });

  it('rejects a plugin that does not match the plugin contract', async () => {
    installPlugin(nodeModules, '@versu/plugin-broken', { name: 'Broken' });
    const loader = newLoader();

    await loader.loadByName(['@versu/plugin-broken']);

    expect(loader.plugins).toEqual([]);
    expect(errors.join('\n')).toMatch(/Failed to load plugin[\s\S]*Configuration validation failed/);
  });

  it('reports a configured plugin that is not installed', async () => {
    const loader = newLoader();

    await loader.loadByName(['@versu/plugin-missing']);

    expect(loader.plugins).toEqual([]);
    expect(errors.join('\n')).toMatch(/Plugin could not be found.*@versu\/plugin-missing/);
  });

  it('loads each plugin once, however often it is asked for', async () => {
    installPlugin(nodeModules, '@versu/plugin-fake', fakePlugin('fake'));
    const loader = newLoader();

    await loader.loadByName(['@versu/plugin-fake']);
    await loader.loadByName(['@versu/plugin-fake']);
    await loader.loadDirect([manualPlugin]);
    await loader.loadDirect([manualPlugin]);

    expect(loader.plugins.map((p) => p.id)).toEqual(['fake', 'manual']);
  });

  it('orders installed plugins before the built-in manual plugin', async () => {
    installPlugin(nodeModules, '@versu/plugin-fake', fakePlugin('fake'));
    const loader = newLoader();

    await loader.loadDirect([manualPlugin]);
    await loader.loadByName(['@versu/plugin-fake']);

    expect(loader.plugins.map((p) => p.id)).toEqual(['fake', 'manual']);
  });

  it('keeps separate loaders independent', async () => {
    installPlugin(nodeModules, '@versu/plugin-fake', fakePlugin('fake'));
    const first = newLoader();
    const second = newLoader();

    await first.loadByName(['@versu/plugin-fake']);

    expect(first.plugins.map((p) => p.id)).toEqual(['fake']);
    expect(second.plugins).toEqual([]);
  });
});
