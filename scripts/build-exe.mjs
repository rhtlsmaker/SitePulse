/**
 * Build a standalone single-file `SitePulse.exe`.
 *
 * Uses Node's built-in SEA builder (`node --build-sea`), so no external
 * packaging dependency (postject, pkg, nexe) is required. The resulting
 * executable embeds the Node runtime plus the bundled server; only the small
 * `web` asset folder sits next to it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const entrySource = join(rootDir, 'scripts', 'sea-entry.ts');
const exeName = 'SitePulse.exe';

/**
 * @param {object} options
 * @param {string} options.outDir  Directory that will receive SitePulse.exe.
 * @returns {Promise<{ exePath: string; bytes: number }>}
 */
export async function buildExecutable({ outDir }) {
  mkdirSync(outDir, { recursive: true });

  const workDir = join(outDir, '.sea-work');
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });

  const bundlePath = join(workDir, 'site-pulse.cjs');
  await build({
    entryPoints: [entrySource],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: bundlePath,
    external: ['node:*'],
    minify: true,
    // CJS output has no import.meta; the CLI guard already treats that as "imported".
    logOverride: { 'empty-import-meta': 'silent' },
  });

  const configPath = join(workDir, 'sea-config.json');
  writeFileSync(
    configPath,
    `${JSON.stringify({
      main: 'site-pulse.cjs',
      // Relative to the work dir, so the executable lands straight in outDir.
      output: `../${exeName}`,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    }, null, 2)}\n`,
    'utf8',
  );

  const exePath = join(outDir, exeName);
  rmSync(exePath, { force: true });
  try {
    execFileSync(process.execPath, ['--build-sea=sea-config.json'], {
      cwd: workDir,
      stdio: 'inherit',
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  if (!existsSync(exePath)) throw new Error(`SEA build produced no executable at ${exePath}`);
  return { exePath, bytes: statSync(exePath).size };
}

// Allow `node scripts/build-exe.mjs [outDir]` for standalone use.
const invokedAsScript = process.argv[1] !== undefined
  && process.argv[1].replace(/\\/g, '/').endsWith('scripts/build-exe.mjs');
if (invokedAsScript) {
  const outDir = process.argv[2] ? join(rootDir, process.argv[2]) : join(rootDir, 'release', 'SitePulse-Exe');
  const { exePath, bytes } = await buildExecutable({ outDir });
  console.log(`SitePulse.exe built: ${exePath} (${(bytes / (1024 * 1024)).toFixed(1)} MB)`);
}
