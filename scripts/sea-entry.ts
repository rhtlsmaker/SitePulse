/**
 * Entry point for the single-file `SitePulse.exe` (Node SEA) build.
 *
 * A double-clicked executable has no arguments and no meaningful working
 * directory, so this resolves everything next to the executable and fills in
 * the CLI defaults that the portable package relies on.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createCli } from '../src/cli.js';

/** Directory holding the executable (and the sibling `web` asset folder). */
const baseDir = dirname(process.execPath);

/**
 * User arguments start at index 2 because argv[0] and argv[1] are the exe.
 * Every default below is absolute, so a double-click (which also sets the
 * working directory to the exe folder) resolves the same files.
 */
const userArgs = process.argv.slice(2);

const DEFAULT_ARGS = ['ui', '--open'];

const DEFAULT_FLAGS: Record<string, string[]> = {
  ui: [
    '--static-dir',
    join(baseDir, 'web'),
    '--db',
    join(baseDir, 'site-pulse.db'),
    '--monitors-file',
    join(baseDir, 'monitors.json'),
  ],
  list: ['--db', join(baseDir, 'site-pulse.db'), '--monitors-file', join(baseDir, 'monitors.json')],
  check: ['--db', join(baseDir, 'site-pulse.db'), '--monitors-file', join(baseDir, 'monitors.json')],
};

function withDefaults(args: string[]): string[] {
  const command = args[0] ?? '';
  const pairs = DEFAULT_FLAGS[command];
  if (!pairs) return args;
  const result = [...args];
  for (let index = 0; index < pairs.length; index += 2) {
    const flag = pairs[index];
    const value = pairs[index + 1];
    if (!flag || value === undefined) continue;
    if (result.includes(flag)) continue;
    result.push(flag, value);
  }
  return result;
}

const effectiveArgs = withDefaults(userArgs.length > 0 ? userArgs : DEFAULT_ARGS);

if (effectiveArgs[0] === 'ui' && !existsSync(join(baseDir, 'web'))) {
  console.warn(`[SitePulse] 웹 자산 폴더를 찾을 수 없습니다: ${join(baseDir, 'web')}`);
  console.warn('[SitePulse] SitePulse.exe 와 같은 폴더에 web 폴더가 있어야 화면이 표시됩니다.');
}

createCli()
  .parseAsync(['node', 'site-pulse', ...effectiveArgs])
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  });
