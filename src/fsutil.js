import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

// Write to a temporary file, flush it to disk, then rename it over the
// target: a crash or power cut leaves either the old file or the new one,
// never half of each.
export async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const handle = await fs.open(tmp, 'w', 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
}

export const writeJson = (file, value) => writeAtomic(file, JSON.stringify(value, null, 2));

// Runs async tasks one at a time per key, so two saves can't interleave
// their read-modify-write of the same file.
export function createLock() {
  const tails = new Map();
  return function withLock(key, task) {
    const run = (tails.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}
