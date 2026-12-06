/**
 * Runs the API server and the Vite client together, with prefixed output.
 *
 *   npm run dev
 *
 * Ctrl-C stops both. If either one exits, the other is stopped too, so nothing is
 * left running in the background. (The server runs in watch mode: if it crashes, e.g.
 * MongoDB is unreachable, it waits for a file change instead of exiting.)
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IS_WINDOWS = process.platform === 'win32';

const APPS = [
  { name: 'server', color: 36 }, // cyan
  { name: 'client', color: 35 }, // magenta
];

const children: ChildProcess[] = [];
let stopping = false;

/** Copies a stream line by line, prefixing each line with the app name. */
function prefixLines(stream: Readable, out: Writable, prefix: string) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const lines = (pending + chunk).split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) out.write(`${prefix} ${line}\n`);
  });
  stream.on('end', () => {
    if (pending) out.write(`${prefix} ${pending}\n`);
  });
}

/** Kills a child and everything it started (npm → node → node --watch child). */
function killTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM'); // the whole process group (spawned detached)
    } catch {
      // Already gone.
    }
  }
}

function stopAll(exitCode: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) killTree(child);
  process.exit(exitCode);
}

for (const { name, color } of APPS) {
  const prefix = `\x1b[${color}m[${name}]\x1b[0m`;
  // Runs each workspace's own "dev" script, so the commands live in one place.
  const child = spawn(`npm run dev -w ${name}`, {
    cwd: ROOT,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !IS_WINDOWS,
    env: { ...process.env, FORCE_COLOR: '1' },
  });
  prefixLines(child.stdout!, process.stdout, prefix);
  prefixLines(child.stderr!, process.stderr, prefix);
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`${prefix} exited with code ${code ?? 'null'}; stopping the other app.`);
    stopAll(code || 1);
  });
  children.push(child);
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
