import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { FileKv } from "../src/lib/store/fileKv.ts";
import { getKv, setKvForTests, UpstashError } from "../src/lib/store/kv.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";
import { UpstashKv } from "../src/lib/store/upstashKv.ts";
import { fakeClock, runKvConformance, setEnv, startFakeUpstash } from "./helpers.ts";

// All file-backend data goes to a throwaway directory — never the project's .cache/appdata.
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aimap-kv-test-"));
let dirCount = 0;
const freshDir = () => path.join(tmpRoot, `d${++dirCount}`);
after(() => fs.rm(tmpRoot, { recursive: true, force: true }));

// --- one suite, three backends -------------------------------------------------------------------

runKvConformance("memory", async () => {
  const clock = fakeClock();
  return { kv: new MemoryKv({ now: clock.now }), advance: clock.advance, cleanup: async () => undefined };
});

runKvConformance("file", async () => {
  const clock = fakeClock();
  return { kv: new FileKv({ dir: freshDir(), now: clock.now }), advance: clock.advance, cleanup: async () => undefined };
});

runKvConformance("upstash", async () => {
  const clock = fakeClock();
  const fake = await startFakeUpstash(clock.now);
  return { kv: new UpstashKv({ url: fake.url, token: fake.token }), advance: clock.advance, cleanup: fake.close };
});

// --- memory specifics ----------------------------------------------------------------------------

test("memory: isPersistent reflects the option (default false)", () => {
  assert.equal(new MemoryKv().isPersistent(), false);
  assert.equal(new MemoryKv({ persistent: true }).isPersistent(), true);
});

// --- file specifics ------------------------------------------------------------------------------

/** Forget the in-process copy so the next FileKv has to read the file, like a restarted server. */
function dropFileKvProcessState(): void {
  delete (globalThis as unknown as Record<string, unknown>).__aimapFileKv;
}

test("file: data survives a restart and is written atomically", async () => {
  const dir = freshDir();
  const a = new FileKv({ dir });
  assert.equal(a.isPersistent(), true);
  await a.set("user:1", { name: "Ada" });
  await a.sadd("users", "1");
  await a.incr("count");

  dropFileKvProcessState();
  const b = new FileKv({ dir });
  assert.deepEqual(await b.get("user:1"), { name: "Ada" });
  assert.deepEqual(await b.smembers("users"), ["1"]);
  assert.equal(await b.incr("count"), 2);

  // Only the data file is left behind — every temp file was renamed into place.
  assert.deepEqual(await fs.readdir(dir), ["kv.json"]);
  JSON.parse(await fs.readFile(path.join(dir, "kv.json"), "utf8"));
});

test("file: two instances on the same file do not lose updates", async () => {
  const dir = freshDir();
  const a = new FileKv({ dir });
  const b = new FileKv({ dir });
  await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).incr("n")));
  assert.equal(await a.get("n"), 40);
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).sadd("s", `m${i}`)));
  assert.equal((await b.smembers("s")).length, 20);
});

test("file: picks up a change made to the file by another process", async () => {
  const dir = freshDir();
  const kv = new FileKv({ dir });
  await kv.set("k", "ours");
  const file = path.join(dir, "kv.json");
  await fs.writeFile(file, JSON.stringify({ version: 1, entries: { k: { v: "theirs, and longer" } } }));
  assert.equal(await kv.get("k"), "theirs, and longer");
});

test("file: expired keys are dropped from the file on the next write", async () => {
  const clock = fakeClock();
  const dir = freshDir();
  const kv = new FileKv({ dir, now: clock.now });
  await kv.set("temp", "x", { exSeconds: 1 });
  clock.advance(2_000);
  await kv.set("keep", "y");
  const stored = JSON.parse(await fs.readFile(path.join(dir, "kv.json"), "utf8")) as { entries: Record<string, unknown> };
  assert.deepEqual(Object.keys(stored.entries), ["keep"]);
});

test("file: an unreadable file is moved aside, not overwritten", async () => {
  const dir = freshDir();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "kv.json"), "{ this is not json");
  const kv = new FileKv({ dir });
  const originalError = console.error;
  console.error = () => undefined;
  try {
    assert.equal(await kv.get("anything"), null);
  } finally {
    console.error = originalError;
  }
  await kv.set("k", 1);
  const files = (await fs.readdir(dir)).sort();
  assert.equal(files.length, 2);
  assert.equal(files[0], "kv.json");
  assert.match(files[1], /^kv\.json\.corrupt-\d+$/);
  assert.equal(await fs.readFile(path.join(dir, files[1]), "utf8"), "{ this is not json");
});

test("file: AIMAP_DATA_DIR overrides the default directory", async () => {
  const dir = freshDir();
  const restore = setEnv({ AIMAP_DATA_DIR: dir });
  try {
    const kv = new FileKv();
    assert.equal(kv.file, path.join(dir, "kv.json"));
  } finally {
    restore();
  }
});

// --- upstash specifics ---------------------------------------------------------------------------

test("upstash: sends the exact REST command arrays with the bearer token", async () => {
  const fake = await startFakeUpstash();
  try {
    // A trailing slash on the configured URL must not produce "//multi-exec".
    const kv = new UpstashKv({ url: `${fake.url}/`, token: fake.token });
    await kv.set("k", { a: 1 });
    await kv.set("t", "v", { exSeconds: 30 });
    await kv.set("c", "id-1", { nx: true });
    await kv.set("both", 5, { exSeconds: 7, nx: true });
    await kv.get("k");
    await kv.mget(["k", "t"]);
    await kv.sadd("s", "a", "b");
    await kv.srem("s", "a");
    await kv.smembers("s");
    await kv.incr("n");
    await kv.incr("rl", 600);
    await kv.del("k", "t");
    // No-ops must not hit the network (Redis rejects SADD/DEL/MGET without arguments).
    await kv.del();
    await kv.sadd("s");
    await kv.srem("s");
    await kv.mget([]);

    assert.deepEqual(
      fake.calls.map((c) => [c.path, c.body]),
      [
        ["/", ["SET", "k", "{\"a\":1}"]],
        ["/", ["SET", "t", "\"v\"", "EX", 30]],
        ["/", ["SET", "c", "\"id-1\"", "NX"]],
        ["/", ["SET", "both", "5", "EX", 7, "NX"]],
        ["/", ["GET", "k"]],
        ["/", ["MGET", "k", "t"]],
        ["/", ["SADD", "s", "a", "b"]],
        ["/", ["SREM", "s", "a"]],
        ["/", ["SMEMBERS", "s"]],
        ["/", ["INCR", "n"]],
        [
          "/multi-exec",
          [
            ["SET", "rl", "0", "EX", 600, "NX"],
            ["INCR", "rl"],
          ],
        ],
        ["/", ["DEL", "k", "t"]],
      ]
    );
    assert.ok(fake.calls.every((c) => c.auth === `Bearer ${fake.token}`));
    assert.equal(kv.isPersistent(), true);
  } finally {
    await fake.close();
  }
});

test("upstash: non-2xx responses throw a typed error carrying the status", async () => {
  const fake = await startFakeUpstash();
  try {
    const kv = new UpstashKv({ url: fake.url, token: fake.token });
    fake.failNext = { status: 500, error: "boom" };
    await assert.rejects(kv.get("k"), (err: unknown) => {
      assert.ok(err instanceof UpstashError);
      assert.equal(err.status, 500);
      assert.match(err.message, /500/);
      assert.match(err.message, /boom/);
      return true;
    });
    fake.failNext = { status: 429, error: "rate limited" };
    await assert.rejects(kv.incr("n", 60), (err: unknown) => err instanceof UpstashError && err.status === 429);

    const wrongToken = new UpstashKv({ url: fake.url, token: "nope" });
    await assert.rejects(wrongToken.set("k", 1), (err: unknown) => err instanceof UpstashError && err.status === 401);
  } finally {
    await fake.close();
  }
});

test("upstash: an unreachable server throws UpstashError", async () => {
  const fake = await startFakeUpstash();
  await fake.close();
  const kv = new UpstashKv({ url: fake.url, token: fake.token });
  await assert.rejects(kv.get("k"), (err: unknown) => err instanceof UpstashError && err.status === undefined);
});

// --- backend selection ---------------------------------------------------------------------------

const NO_KV_ENV = {
  KV_REST_API_URL: undefined,
  KV_REST_API_TOKEN: undefined,
  UPSTASH_REDIS_REST_URL: undefined,
  UPSTASH_REDIS_REST_TOKEN: undefined,
  VERCEL: undefined,
};

test("getKv: KV env → Upstash; Vercel without KV → non-persistent memory; otherwise → file", () => {
  setKvForTests(null);
  const dir = freshDir();
  const originalWarn = console.warn;
  console.warn = () => undefined;
  let restore = setEnv({ ...NO_KV_ENV, AIMAP_DATA_DIR: dir });
  try {
    const file = getKv();
    assert.ok(file instanceof FileKv);
    assert.equal(file.file, path.join(dir, "kv.json"));
    assert.equal(getKv(), file, "same instance while the environment is unchanged");
    restore();

    restore = setEnv({ ...NO_KV_ENV, VERCEL: "1" });
    const memory = getKv();
    assert.ok(memory instanceof MemoryKv);
    assert.equal(memory.isPersistent(), false);
    assert.equal(getKv(), memory, "the memory store must be reused or its data would vanish per call");
    restore();

    // KV env wins even on Vercel; both variable naming schemes work.
    restore = setEnv({ ...NO_KV_ENV, VERCEL: "1", KV_REST_API_URL: "http://127.0.0.1:1", KV_REST_API_TOKEN: "t" });
    assert.ok(getKv() instanceof UpstashKv);
    restore();
    restore = setEnv({ ...NO_KV_ENV, UPSTASH_REDIS_REST_URL: "http://127.0.0.1:1", UPSTASH_REDIS_REST_TOKEN: "t" });
    assert.ok(getKv() instanceof UpstashKv);
    restore();

    // A URL without a token is not a usable KV config.
    restore = setEnv({ ...NO_KV_ENV, AIMAP_DATA_DIR: dir, KV_REST_API_URL: "http://127.0.0.1:1" });
    assert.ok(getKv() instanceof FileKv);
  } finally {
    restore();
    console.warn = originalWarn;
    setKvForTests(null);
  }
});

test("setKvForTests: injects a store and null restores env-based selection", () => {
  const injected = new MemoryKv();
  setKvForTests(injected);
  assert.equal(getKv(), injected);
  const restore = setEnv({ ...NO_KV_ENV, AIMAP_DATA_DIR: freshDir() });
  try {
    setKvForTests(null);
    assert.ok(getKv() instanceof FileKv);
  } finally {
    restore();
    setKvForTests(null);
  }
});
