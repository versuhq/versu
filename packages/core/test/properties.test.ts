import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseProperties, upsertProperties, upsertProperty } from '../src/utils/properties.js';

describe('properties files', () => {
  let tmp: string;
  let file: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'versu-properties-'));
    file = path.join(tmp, 'gradle.properties');
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('parseProperties', () => {
    it('reads `=` and `:` delimited values and trims whitespace', async () => {
      fs.writeFileSync(file, 'version=1.2.3\ncore.version : 2.0.0\n  spaced.key =  value with spaces  \n');

      const properties = await parseProperties(file);

      expect(Object.fromEntries(properties)).toEqual({
        version: '1.2.3',
        'core.version': '2.0.0',
        'spaced.key': 'value with spaces',
      });
    });

    it('skips comments, blank lines and lines without a value', async () => {
      fs.writeFileSync(file, '# comment\n! also a comment\n\nkeyOnly\nempty=\nversion=1.0.0\n');

      const properties = await parseProperties(file);

      expect(Object.fromEntries(properties)).toEqual({ version: '1.0.0' });
    });
  });

  describe('upsertProperties', () => {
    it('updates existing keys in place and appends new ones', async () => {
      fs.writeFileSync(file, '# header\nversion=1.0.0\nother=keep\n');

      await upsertProperties(
        file,
        new Map([
          ['version', '1.1.0'],
          ['added', 'yes'],
        ]),
      );

      expect(fs.readFileSync(file, 'utf8')).toBe('# header\nversion=1.1.0\nother=keep\nadded=yes\n');
    });

    it('matches keys literally, not as regular expressions', async () => {
      fs.writeFileSync(file, 'appXversion=9.9.9\napp.version=1.0.0\n');

      await upsertProperty(file, 'app.version', '1.1.0');

      expect(fs.readFileSync(file, 'utf8')).toBe('appXversion=9.9.9\napp.version=1.1.0\n');
    });

    it('updates a `:` delimited key and adds a newline before appending', async () => {
      fs.writeFileSync(file, 'version: 1.0.0');

      await upsertProperties(
        file,
        new Map([
          ['version', '1.1.0'],
          ['next', 'x'],
        ]),
      );

      expect(fs.readFileSync(file, 'utf8')).toBe('version=1.1.0\nnext=x\n');
    });

    it('creates the file when it does not exist', async () => {
      await upsertProperties(
        file,
        new Map([
          ['a', '1'],
          ['b', '2'],
        ]),
      );

      expect(fs.readFileSync(file, 'utf8')).toBe('a=1\nb=2\n');
    });

    it('does nothing for an empty update', async () => {
      await upsertProperties(file, new Map());

      expect(fs.existsSync(file)).toBe(false);
    });
  });
});
