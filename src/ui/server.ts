import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { SiteMonitorManager } from '../monitor/index.js';
import type { UiServerHandle, UiServerOptions } from '../types/index.js';
import { handleApiRequest } from './api.js';
import { resolveSafeStaticPath } from './security.js';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function end(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
}

/**
 * Cache policy for UI files.
 *
 * Vite fingerprints everything under `/assets/`, so those can be cached hard.
 * The HTML shell must never be cached: a stale shell points at a bundle hash
 * that no longer exists after a rebuild, which renders as a blank page.
 */
function cacheControlFor(pathname: string): string {
  return pathname.startsWith('/assets/')
    ? 'public, max-age=31536000, immutable'
    : 'no-store, must-revalidate';
}

interface EmbeddedAsset {
  body: Uint8Array;
  mime: string;
}

/** Embedded `web/*` assets read from the single-executable payload, if any. */
let embeddedAssets: Map<string, EmbeddedAsset> | null | undefined;

/**
 * Load the web UI bundled inside `SitePulse.exe`.
 *
 * Node's SEA exposes the injected assets through `node:sea`; a normal `node`
 * run (or an unsupported build) simply returns null so callers keep using the
 * on-disk `web` folder.
 */
async function loadEmbeddedAssets(): Promise<Map<string, EmbeddedAsset> | null> {
  if (embeddedAssets !== undefined) return embeddedAssets;
  try {
    const sea = await import('node:sea');
    if (!sea.isSea()) {
      embeddedAssets = null;
      return null;
    }
    const keys = sea.getAssetKeys().filter((key) => key.startsWith('web/'));
    if (keys.length === 0) {
      embeddedAssets = null;
      return null;
    }
    const map = new Map<string, EmbeddedAsset>();
    for (const key of keys) {
      const pathname = `/${key.slice('web/'.length)}`;
      map.set(pathname, {
        body: new Uint8Array(sea.getAsset(key)),
        mime: mime[extname(pathname)] ?? 'application/octet-stream',
      });
    }
    embeddedAssets = map;
    return map;
  } catch {
    embeddedAssets = null;
    return null;
  }
}

/** Serve a request straight from the executable payload when possible. */
async function serveEmbedded(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const assets = await loadEmbeddedAssets();
  if (!assets) return false;

  const wantsIndex = pathname === '/' || pathname === '' || !extname(pathname);
  const asset = assets.get(pathname) ?? (wantsIndex ? assets.get('/index.html') : undefined);
  if (!asset) return false;

  res.writeHead(200, {
    'Content-Type': asset.mime,
    'Cache-Control': cacheControlFor(pathname),
  });
  if (req.method === 'HEAD') res.end();
  else res.end(Buffer.from(asset.body.buffer, asset.body.byteOffset, asset.body.byteLength));
  return true;
}

/**
 * Open a URL in the user's default browser.
 *
 * Deliberately avoids `cmd.exe`: `cmd /c start <url>` is one of the constructs
 * endpoint protection flags most often, and it is unnecessary here. Windows
 * Explorer performs a ShellExecute on the URL, which is exactly what clicking a
 * link does. `rundll32` is only a fallback if Explorer cannot be spawned.
 */
export async function openInBrowser(url: string): Promise<void> {
  const { execFile } = await import('node:child_process');
  const launch = (file: string, args: string[]): Promise<boolean> =>
    new Promise((resolve) => {
      try {
        const child = execFile(file, args, () => {
          // Explorer exits non-zero even on success, so the exit code is ignored.
        });
        child.once('error', () => resolve(false));
        child.unref();
        resolve(true);
      } catch {
        resolve(false);
      }
    });

  if (process.platform === 'win32') {
    if (await launch('explorer.exe', [url])) return;
    await launch('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
    return;
  }
  if (process.platform === 'darwin') {
    await launch('open', [url]);
    return;
  }
  await launch('xdg-open', [url]);
}

/**
 * True when something answering like SitePulse is already listening on the
 * given loopback address, which lets a launcher reuse it instead of starting a
 * second monitoring process and doubling the network load.
 */
export async function isSitePulseRunning(host: string, port: number, timeoutMs = 1200): Promise<string | undefined> {
  const url = `http://${host}:${port}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${url}/api/health`, { signal: controller.signal });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { ok?: boolean; service?: string };
    return body.ok === true && body.service === 'site-pulse' ? url : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function createUiServer(options: UiServerOptions): Promise<UiServerHandle> {
  const staticDir = options.staticDir ?? join(process.cwd(), 'dist', 'web');
  const monitorManager = new SiteMonitorManager(options.dbPath, options.monitorsFilePath);
  const sockets = new Set<{ destroy(): void }>();
  let boundPort = options.port;

  const server = createServer(async (req, res) => {
    if (req.socket) sockets.add(req.socket);
    res.on('close', () => { if (req.socket) sockets.delete(req.socket); });
    const requestUrl = req.url ?? '/';
    if (requestUrl.includes('..') || /%2e%2e/i.test(requestUrl) || requestUrl.includes('\\')) {
      end(res, 403, 'Forbidden');
      return;
    }
    if (await handleApiRequest(req, res, monitorManager, options.host, boundPort)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      end(res, 405, 'Method not allowed');
      return;
    }
    const pathname = (() => {
      try { return new URL(requestUrl, `http://${options.host}:${boundPort}`).pathname; }
      catch (error) { return `__invalid__${error instanceof Error ? error.message : String(error)}`; }
    })();
    if (pathname.startsWith('__invalid__') || pathname.includes('..') || pathname.includes('\\')) {
      end(res, 403, 'Forbidden');
      return;
    }
    const safePath = resolveSafeStaticPath(staticDir, pathname);
    if (!safePath || (pathname.startsWith('/assets/') && pathname.endsWith('/'))) {
      end(res, 403, 'Forbidden');
      return;
    }

    // Assets and files with an extension must match exactly; anything else may
    // fall back to the SPA shell.
    const isAssetRequest = pathname.startsWith('/assets/') || extname(pathname) !== '';

    // 1) A file that exists on disk wins, so a rebuilt `web` folder is honoured.
    let candidate = safePath;
    let fileExists = false;
    try {
      fileExists = (await stat(candidate)).isFile();
    } catch {
      fileExists = false;
    }
    if (!fileExists && !isAssetRequest) {
      const indexPath = resolveSafeStaticPath(staticDir, '/index.html');
      if (indexPath) {
        try {
          if ((await stat(indexPath)).isFile()) {
            candidate = indexPath;
            fileExists = true;
          }
        } catch {
          fileExists = false;
        }
      }
    }
    if (fileExists) {
      const body = await readFile(candidate);
      res.writeHead(200, {
        'Content-Type': mime[extname(candidate)] ?? 'application/octet-stream',
        'Cache-Control': cacheControlFor(pathname),
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
      return;
    }

    // 2) Otherwise serve the copy embedded in SitePulse.exe, so the executable
    //    works with no sibling `web` folder at all.
    if (await serveEmbedded(req, res, pathname)) return;
    end(res, 404, 'Not found');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;
  boundPort = port;
  const url = `http://${options.host}:${port}`;

  if (options.openBrowser) {
    await openInBrowser(url);
  }

  return {
    url,
    host: options.host,
    port,
    close: async () => {
      await monitorManager.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}
