import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson, writeJson, writeAtomic, createLock } from './fsutil.js';

export const MAX_CONTENT = 2_000_000; // characters, roughly four novels
const ID = /^[a-f0-9]{32}$/;

// Layout: <dataDir>/files/<userId>/index.json holds every file's metadata
// (title, createdAt, updatedAt, version); <id>.txt holds the text itself.
export function createStore(dataDir) {
  const lock = createLock();
  const dir = (userId) => path.join(dataDir, 'files', userId);
  const indexFile = (userId) => path.join(dir(userId), 'index.json');
  const textFile = (userId, id) => path.join(dir(userId), `${id}.txt`);
  const readIndex = (userId) => readJson(indexFile(userId), []);

  async function list(userId) {
    const index = await readIndex(userId);
    return index.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async function get(userId, id) {
    if (!ID.test(id)) return null;
    const meta = (await readIndex(userId)).find((f) => f.id === id);
    if (!meta) return null;
    return { ...meta, content: await fs.readFile(textFile(userId, id), 'utf8') };
  }

  function create(userId, content) {
    return lock(userId, async () => {
      const index = await readIndex(userId);
      const now = new Date().toISOString();
      const meta = {
        id: crypto.randomBytes(16).toString('hex'),
        title: titleOf(content),
        createdAt: now,
        updatedAt: now,
        version: 1,
      };
      await writeAtomic(textFile(userId, meta.id), content);
      index.push(meta);
      await writeJson(indexFile(userId), index);
      return meta;
    });
  }

  // `version` is the one the client loaded. If the file was saved elsewhere
  // since (another tab or device), refuse instead of overwriting that text.
  async function update(userId, id, content, version) {
    if (!ID.test(id)) return { status: 'missing' };
    return lock(userId, async () => {
      const index = await readIndex(userId);
      const meta = index.find((f) => f.id === id);
      if (!meta) return { status: 'missing' };
      if (meta.version !== version) return { status: 'conflict', meta };
      await writeAtomic(textFile(userId, id), content);
      meta.title = titleOf(content);
      meta.updatedAt = new Date().toISOString();
      meta.version += 1;
      await writeJson(indexFile(userId), index);
      return { status: 'ok', meta };
    });
  }

  return { list, get, create, update };
}

// A file is named by its first non-empty line, so there is nothing to manage.
export function titleOf(content) {
  const line = content.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  if (!line) return 'Untitled';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
