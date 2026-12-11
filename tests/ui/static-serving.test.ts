import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startUiServer } from '../../src/ui/index.js';

let tempDir = '';
let server: Awaited<ReturnType<typeof startUiServer>> | undefined;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'site-pulse-static-'));
  const staticDir = join(tempDir, 'web');
  await mkdir(join(staticDir, 'assets'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<div id="root">SitePulse</div>');
  await writeFile(join(staticDir, 'assets', 'app.js'), 'console.log("bundle");');
  await writeFile(join(staticDir, 'assets', 'app.css'), 'body{color:#fff}');
  server = await startUiServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: join(tempDir, 'static.sqlite'),
    staticDir,
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  // The monitor manager rewrites monitors.json while closing, so retry briefly.
  await rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('static asset serving', () => {
  it('serves the shell, hashed assets, and the correct content types', async () => {
    const base = server?.url;
    expect(base).toBeTruthy();

    const index = await fetch(`${base}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toContain('text/html');
    expect(await index.text()).toContain('SitePulse');

    const js = await fetch(`${base}/assets/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(await js.text()).toContain('bundle');

    const css = await fetch(`${base}/assets/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
  });

  it('falls back to index.html for extension-less routes only', async () => {
    const base = server?.url;
    const spa = await fetch(`${base}/some/deep/route`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('SitePulse');

    // A missing file with an extension must stay a 404, never the SPA shell.
    const missingAsset = await fetch(`${base}/assets/missing.js`);
    expect(missingAsset.status).toBe(404);
    expect(await missingAsset.text()).not.toContain('SitePulse');

    const missingRoute = await fetch(`${base}/missing.json`);
    expect(missingRoute.status).toBe(404);
  });

  it('never caches the HTML shell but caches fingerprinted assets', async () => {
    const base = server?.url;

    // A cached shell would point at an old bundle hash and render a blank page.
    const index = await fetch(`${base}/`);
    expect(index.headers.get('cache-control')).toContain('no-store');

    const spa = await fetch(`${base}/some/deep/route`);
    expect(spa.headers.get('cache-control')).toContain('no-store');

    const js = await fetch(`${base}/assets/app.js`);
    expect(js.headers.get('cache-control')).toContain('immutable');
  });

  it('answers HEAD without a body and rejects traversal', async () => {
    const base = server?.url;
    const head = await fetch(`${base}/assets/app.js`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');

    expect((await fetch(`${base}/..%2f..%2fpackage.json`)).status).toBe(403);
    expect((await fetch(`${base}/assets/..%5c..%5cpackage.json`)).status).toBe(403);
  });

  it('does not serve a stale shell when the asset folder is absent', async () => {
    // No embedded payload exists in a plain node run, so a missing folder is a 404.
    await server?.close();
    server = await startUiServer({
      host: '127.0.0.1',
      port: 0,
      dbPath: join(tempDir, 'static2.sqlite'),
      staticDir: join(tempDir, 'does-not-exist'),
    });
    const base = server.url;
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/assets/app.js`)).status).toBe(404);
    // The API must keep working regardless of the UI assets.
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });
});
