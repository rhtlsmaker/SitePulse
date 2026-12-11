/**
 * Build a standalone single-file `SitePulse.exe`.
 *
 * Uses Node's built-in SEA builder (`node --build-sea`), so no external
 * packaging dependency (postject, pkg, nexe) is required. The resulting
 * executable embeds the Node runtime plus the bundled server; only the small
 * `web` asset folder sits next to it.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const entrySource = join(rootDir, 'scripts', 'sea-entry.ts');
const exeName = 'SitePulse.exe';

/** Every regular file under `dir`, as posix-style paths relative to it. */
function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full, base));
    else if (entry.isFile()) files.push(relative(base, full).split(/[\\/]/).join('/'));
  }
  return files;
}

/**
 * Delete a path, retrying briefly. Antivirus scanners commonly hold a
 * freshly written 100 MB executable open for a moment on Windows.
 */
function removeWithRetry(target, attempts = 8, delayMs = 400) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === attempts - 1) throw error;
      // Synchronous sleep without spawning anything.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

/**
 * @param {object} options
 * @param {string} options.outDir  Directory that will receive SitePulse.exe.
 * @param {string} [options.webDir] Built web assets to embed into the executable.
 * @returns {Promise<{ exePath: string; bytes: number; embeddedFiles: number }>}
 */
export async function buildExecutable({ outDir, webDir }) {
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

  // Embed the built web UI so the executable works with no sibling folder.
  const assets = {};
  let embeddedFiles = 0;
  const webSource = webDir ?? join(rootDir, 'dist', 'web');
  if (existsSync(webSource)) {
    const staged = join(workDir, 'sea-web');
    cpSync(webSource, staged, { recursive: true });
    for (const rel of walkFiles(staged)) {
      assets[`web/${rel}`] = `sea-web/${rel}`;
      embeddedFiles += 1;
    }
  }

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
      assets,
    }, null, 2)}\n`,
    'utf8',
  );

  const exePath = join(outDir, exeName);
  removeWithRetry(exePath);
  try {
    execFileSync(process.execPath, ['--build-sea=sea-config.json'], {
      cwd: workDir,
      stdio: 'inherit',
    });
  } finally {
    removeWithRetry(workDir);
  }

  if (!existsSync(exePath)) throw new Error(`SEA build produced no executable at ${exePath}`);
  return { exePath, bytes: statSync(exePath).size, embeddedFiles };
}

// Allow `node scripts/build-exe.mjs [outDir]` for standalone use.
const invokedAsScript = process.argv[1] !== undefined
  && process.argv[1].replace(/\\/g, '/').endsWith('scripts/build-exe.mjs');
if (invokedAsScript) {
  const outDir = process.argv[2] ? join(rootDir, process.argv[2]) : join(rootDir, 'release', 'SitePulse-Exe');
  const { exePath, bytes, embeddedFiles } = await buildExecutable({ outDir });
  console.log(
    `SitePulse.exe built: ${exePath} (${(bytes / (1024 * 1024)).toFixed(1)} MB, web assets embedded: ${embeddedFiles})`,
  );
}
