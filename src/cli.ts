#!/usr/bin/env node
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { SiteMonitorManager } from './monitor/index.js';
import { isSitePulseRunning, openInBrowser, startUiServer } from './ui/index.js';

interface UiOptions {
  host: string;
  port: string;
  db: string;
  open?: boolean;
  staticDir?: string;
  monitorsFile?: string;
}

interface BaseMonitorOptions {
  db: string;
  monitorsFile?: string;
  json?: boolean;
}

function integerOption(value: string, name: string, minimum = 0): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer greater than or equal to ${minimum}; received ${value}`);
  }
  return parsed;
}

function resolveMonitorsFilePath(dbPath: string, monitorsFile?: string): string {
  return monitorsFile ? resolve(monitorsFile) : join(dirname(resolve(dbPath)), 'monitors.json');
}

export function createCli(): Command {
  const program = new Command();
  program
    .name('site-pulse')
    .description('Local multi-site real-time URL monitor, live screenshot wallboard, and outage logger')
    .version('0.1.0');

  program
    .command('ui')
    .description('Start the SitePulse monitoring web interface and live wallboard')
    .option('--host <host>', 'HTTP bind host', '127.0.0.1')
    .option('--port <n>', 'HTTP port', '4174')
    .option('--db <path>', 'SQLite database path', 'site-pulse.db')
    .option('--monitors-file <path>', 'JSON file for pre-registered/persistent monitor URLs')
    .option('--open', 'Open the interface in the default browser', false)
    .option('--static-dir <dir>', 'Built web assets directory')
    .action(async (options: UiOptions) => {
      const port = integerOption(options.port, '--port');
      const monitorsFilePath = resolveMonitorsFilePath(options.db, options.monitorsFile);
      let handle;
      try {
        handle = await startUiServer({
          host: options.host,
          port,
          dbPath: options.db,
          staticDir: options.staticDir,
          openBrowser: Boolean(options.open),
          monitorsFilePath,
        });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code !== 'EADDRINUSE' || port === 0) throw error;
        // Double-clicking the launcher twice must not start a second monitoring
        // process: if our own UI already owns the port, just surface it.
        const running = await isSitePulseRunning(options.host, port);
        if (running) {
          console.log(`SitePulse is already running at ${running}`);
          if (options.open) await openInBrowser(running);
          return;
        }
        handle = await startUiServer({
          host: options.host,
          port: 0,
          dbPath: options.db,
          staticDir: options.staticDir,
          openBrowser: Boolean(options.open),
          monitorsFilePath,
        });
      }
      console.log(`SitePulse UI listening at ${handle.url}`);
      await new Promise<void>((resolveShutdown) => {
        const shutdown = (): void => { void handle.close().then(resolveShutdown); };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
    });

  program
    .command('list')
    .description('List registered monitor targets and latest status')
    .option('--db <path>', 'SQLite database path', 'site-pulse.db')
    .option('--monitors-file <path>', 'JSON file for pre-registered/persistent monitor URLs')
    .option('--json', 'Print monitor summaries as JSON')
    .action(async (options: BaseMonitorOptions) => {
      const manager = new SiteMonitorManager(options.db, resolveMonitorsFilePath(options.db, options.monitorsFile));
      try {
        const data = manager.listMonitors();
        if (options.json) {
          console.log(JSON.stringify(data, null, 2));
        } else if (data.monitors.length === 0) {
          console.log('No monitor targets registered.');
        } else {
          for (const item of data.monitors) {
            const status = item.latestCheck
              ? `${item.latestCheck.statusCode || 'ERR'} (${item.latestCheck.durationMs}ms)`
              : 'PENDING';
            console.log(`${item.target.name}\t${status}\t${item.target.intervalSec}s\t${item.target.url}`);
          }
        }
      } finally {
        await manager.close();
      }
    });

  program
    .command('check')
    .description('Run a one-shot check across all registered monitor targets')
    .option('--db <path>', 'SQLite database path', 'site-pulse.db')
    .option('--monitors-file <path>', 'JSON file for pre-registered/persistent monitor URLs')
    .option('--json', 'Print check results as JSON')
    .action(async (options: BaseMonitorOptions) => {
      const manager = new SiteMonitorManager(options.db, resolveMonitorsFilePath(options.db, options.monitorsFile));
      try {
        const data = await manager.checkAll();
        if (options.json) {
          console.log(JSON.stringify(data, null, 2));
        } else {
          console.log(
            `Checked ${data.overview.totalSites} sites: ${data.overview.healthySites} healthy, ` +
            `${data.overview.degradedSites} degraded (avg ${data.overview.avgDurationMs}ms)`,
          );
          for (const item of data.monitors) {
            const latest = item.latestCheck;
            const label = latest?.healthy ? 'UP' : 'DOWN';
            console.log(`[${label}] ${item.target.name} (${latest?.statusCode ?? 0}, ${latest?.durationMs ?? 0}ms) ${item.target.url}`);
          }
        }
      } finally {
        await manager.close();
      }
    });

  return program;
}

function isMainEntry(): boolean {
  // Bundled/CJS builds have no usable import.meta.url; treat those as imported.
  try {
    if (!process.argv[1]) return false;
    const selfPath = resolve(fileURLToPath(import.meta.url));
    const invokedPath = resolve(process.argv[1]);
    return process.platform === 'win32'
      ? selfPath.toLowerCase() === invokedPath.toLowerCase()
      : selfPath === invokedPath;
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  createCli().parseAsync(process.argv).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  });
}
