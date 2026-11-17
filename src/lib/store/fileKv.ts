// Local-dev KV backend: one JSON file under .cache/appdata (git-ignored), so sign-ups and admin
// settings survive dev-server restarts without running a database. Not used on Vercel (read-only
// project dir, per-instance temp dir) — see getKv().
//
// Every operation is: take the per-file lock → load the file → apply the operation with MemoryKv →
// write atomically (temp file + rename). The lock and the parsed state live on globalThis because
// `next dev` may load this module more than once; two module instances with their own locks would
// interleave read-modify-write cycles and lose data.

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Kv, KvSetOptions } from "./kv.ts";
import { MemoryKv, type KvEntry } from "./memoryKv.ts";

export interface FileKvOptions {
  /** Directory for the data file. Defaults to AIMAP_DATA_DIR, then <cwd>/.cache/appdata. */
  dir?: string;
  now?: () => number;
}

interface LoadedState {
  data: Map<string, KvEntry>;
  /** File identity when we last read/wrote it; a mismatch means someone else changed the file. */
  mtimeMs: number;
  size: number;
}
interface FileKvGlobal {
  locks: Map<string, Promise<unknown>>;
  states: Map<string, LoadedState>;
}
const GLOBAL_KEY = "__aimapFileKv";
function shared(): FileKvGlobal {
  const g = globalThis as unknown as Record<string, FileKvGlobal | undefined>;
  return (g[GLOBAL_KEY] ??= { locks: new Map(), states: new Map() });
}

export function defaultDataDir(): string {
  return process.env.AIMAP_DATA_DIR?.trim() || path.join(process.cwd(), ".cache", "appdata");
}

export class FileKv implements Kv {
  readonly file: string;
  private now: () => number;

  constructor(opts: FileKvOptions = {}) {
    this.file = path.resolve(opts.dir ?? defaultDataDir(), "kv.json");
    this.now = opts.now ?? Date.now;
  }

  /** Serializes all operations on this file within the process. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const { locks } = shared();
    const prev = locks.get(this.file) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    locks.set(
      this.file,
      run.catch(() => undefined)
    );
    return run;
  }

  private async load(): Promise<Map<string, KvEntry>> {
    const { states } = shared();
    const cached = states.get(this.file);
    let stat: { mtimeMs: number; size: number } | null = null;
    try {
      stat = await fs.stat(this.file);
    } catch {
      /* no file yet */
    }
    if (!stat) {
      const data = new Map<string, KvEntry>();
      states.set(this.file, { data, mtimeMs: 0, size: 0 });
      return data;
    }
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;

    const text = await fs.readFile(this.file, "utf8");
    let data: Map<string, KvEntry>;
    try {
      const parsed = JSON.parse(text) as { entries?: Record<string, KvEntry> };
      if (!parsed || typeof parsed !== "object" || typeof parsed.entries !== "object" || parsed.entries === null) {
        throw new Error("unexpected shape");
      }
      data = new Map(Object.entries(parsed.entries));
    } catch (err) {
      // Never silently overwrite a file we cannot read (it holds user accounts): keep it aside.
      const aside = `${this.file}.corrupt-${Date.now()}`;
      await fs.rename(this.file, aside);
      console.error(`[kv] ${this.file} was unreadable (${String(err)}); moved to ${aside} and starting empty.`);
      data = new Map<string, KvEntry>();
      states.set(this.file, { data, mtimeMs: 0, size: 0 });
      return data;
    }
    states.set(this.file, { data, mtimeMs: stat.mtimeMs, size: stat.size });
    return data;
  }

  private async save(data: Map<string, KvEntry>): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: 1, entries: Object.fromEntries(data) }, null, 1));
    await fs.rename(tmp, this.file);
    const stat = await fs.stat(this.file);
    shared().states.set(this.file, { data, mtimeMs: stat.mtimeMs, size: stat.size });
  }

  private run<T>(write: boolean, op: (mem: MemoryKv) => Promise<T>): Promise<T> {
    return this.lock(async () => {
      const data = await this.load();
      const mem = new MemoryKv({ data, now: this.now });
      try {
        const out = await op(mem);
        if (write) {
          mem.purgeExpired();
          await this.save(data);
        }
        return out;
      } catch (err) {
        // The in-memory copy may be ahead of the disk now; force a re-read next time.
        shared().states.delete(this.file);
        throw err;
      }
    });
  }

  get<T>(key: string): Promise<T | null> {
    return this.run(false, (m) => m.get<T>(key));
  }
  set(key: string, value: unknown, opts?: KvSetOptions): Promise<boolean> {
    return this.run(true, (m) => m.set(key, value, opts));
  }
  del(...keys: string[]): Promise<void> {
    return this.run(true, (m) => m.del(...keys));
  }
  mget<T>(keys: string[]): Promise<(T | null)[]> {
    return this.run(false, (m) => m.mget<T>(keys));
  }
  sadd(key: string, ...members: string[]): Promise<void> {
    return this.run(true, (m) => m.sadd(key, ...members));
  }
  srem(key: string, ...members: string[]): Promise<void> {
    return this.run(true, (m) => m.srem(key, ...members));
  }
  smembers(key: string): Promise<string[]> {
    return this.run(false, (m) => m.smembers(key));
  }
  incr(key: string, exSecondsOnCreate?: number): Promise<number> {
    return this.run(true, (m) => m.incr(key, exSecondsOnCreate));
  }
  isPersistent(): boolean {
    return true;
  }
}
