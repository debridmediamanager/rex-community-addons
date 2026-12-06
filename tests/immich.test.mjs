import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Answers recorded from Immich 3.4.2 (2026-12-06), trimmed: the album "Family 2019" with four
// videos, its metadata search, and what /original answers a key without asset.download. With
// that permission it answered 206. Immich's /video/playback of an HEVC upload is its 720p H.264
// copy once its transcode finishes, and the file itself until then.
const { default: immich } = await import(process.env.REX_TEST_IMMICH_SOURCE || "../addons/immich/main.js");
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const fixture = async (name) => JSON.parse(await read(`./fixtures/immich/${name}`));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

const API = "http://192.168.88.244:18602/api";
const SCOPE = hash("sha256", API);
const config = { server: "192.168.88.244:18602", api_key: "test-key", albums: ["Family 2019"] };

function memory() {
  const state = new Map();
  return {
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, value)),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

async function server(t, { download }) {
  const [albums, album, search, refused] = await Promise.all(
    ["albums.json", "album.json", "search-metadata.json", "original-without-asset-download.json"].map(fixture));
  t.mock.method(globalThis, "fetch", async (link, options = {}) => {
    assert.equal(options.headers["x-api-key"], "test-key");
    const path = link.slice(API.length);
    if (path === "/albums") return { ok: true, status: 200, json: async () => albums };
    if (path === `/albums/${album.id}`) return { ok: true, status: 200, json: async () => album };
    if (path === "/search/metadata") return { ok: true, status: 200, json: async () => search };
    if (/^\/assets\/[\da-f-]{36}\/original$/.test(path)) {
      assert.equal(options.headers.Range, "bytes=0-0");
      return download ? { ok: true, status: 206 } : { ok: false, status: refused.status, json: async () => refused.body };
    }
    throw new Error(`no answer for ${link}`);
  });
  return { album, search };
}

const opened = async (id) => new URL((await immich.open(id, { config })).url).pathname;

test("Immich plays a video's original file when the key may download it", async (t) => {
  await server(t, { download: true });
  globalThis.storage = memory();
  const { items } = await immich.items({ config });
  assert.equal(items.length, 4);
  for (const item of items) assert.match(await opened(item.id), /\/original$/);
});

test("Immich plays its playback copy when the key may not download", async (t) => {
  await server(t, { download: false });
  globalThis.storage = memory();
  const { items } = await immich.items({ config });
  for (const item of items) assert.match(await opened(item.id), /\/video\/playback$/);
});

test("Immich keeps playing what an earlier version listed, and gives a new video its original", async (t) => {
  const { album, search } = await server(t, { download: true });
  globalThis.storage = memory();
  const [old, , , added] = search.assets.items;
  // What 1.0.0 left in storage after listing the first three videos.
  const key = `${SCOPE}-${album.id}`;
  storage.set(`sequence:${key}:2019`, 2);
  storage.set(`sequence:${key}:2020`, 1);
  storage.set(`episode:${SCOPE}:${album.id}:${search.assets.items[0].id}:2019`, 1);
  storage.set(`episode:${SCOPE}:${album.id}:${search.assets.items[1].id}:2019`, 2);
  storage.set(`episode:${SCOPE}:${album.id}:${search.assets.items[2].id}:2020`, 1);
  const { items } = await immich.items({ config });
  const byAsset = new Map(items.map((item) => [item.id.split(":")[2], item]));
  assert.deepEqual(search.assets.items.slice(0, 3).map((asset) => byAsset.get(asset.id).episode), [1, 2, 1]);
  assert.match(await opened(byAsset.get(old.id).id), /\/video\/playback$/);
  assert.match(await opened(byAsset.get(added.id).id), /\/original$/);
});

// Changed deliberately (2026-12-06): 1.1.0 forgot the episode number of a video the last sync
// didn't list. Taken out of its album and put back (Immich 3.4.2, 150 of 205 videos), or kept by rex
// through a refused sync, a video then took the next number: episode 2 came back as 69.
test("Immich keeps the episode number of a video that left the album", async (t) => {
  const { album, search } = await server(t, { download: true });
  globalThis.storage = memory();
  const gone = `episode:${SCOPE}:${album.id}:00000000-0000-4000-8000-000000000000:2018`;
  storage.set(gone, { episode: 1, sync: Date.now() - 365 * 24 * 60 * 60 * 1000 });
  await immich.items({ config });
  assert.deepEqual(storage.get(gone)?.episode, 1);
  assert.equal(storage.keys("episode:").length, search.assets.items.length + 1);
});

// A key that loses asset.download after its videos were fixed on their originals: Immich 3.4.2
// answered 403 for every one, and the sync said nothing. The videos keep their originals (their
// probes are of them); the sync warns, and opening one says what the key needs.
test("Immich says the key needs asset.download when it lost it", async (t) => {
  await server(t, { download: true });
  globalThis.storage = memory();
  const { items } = await immich.items({ config });
  t.mock.restoreAll();
  await server(t, { download: false });
  const again = await immich.items({ config });
  assert.deepEqual(again.items.map((item) => item.id), items.map((item) => item.id));
  assert.equal(again.warnings?.length, 1);
  assert.match(again.warnings[0], /4 videos .*asset\.download/);
  await assert.rejects(immich.open(items[0].id, { config }), /needs asset\.download/);
});

test("Immich's help text names every permission the addon uses", async () => {
  const manifest = JSON.parse(await read(process.env.REX_TEST_IMMICH_MANIFEST || "../addons/immich/manifest.json"));
  const help = manifest.config.find((setting) => setting.key === "api_key").help;
  for (const permission of ["album.read", "asset.read", "asset.view", "asset.download"]) assert.ok(help.includes(permission), permission);
});

// Every id held a hash of the address as typed, so a new address for the same server replaced
// every video in rex. The address an install first synced is kept as its key.
test("Immich keeps every id and episode when the server's address changes", async (t) => {
  await server(t, { download: true });
  globalThis.storage = memory();
  const line = (item) => `${item.id} ${item.path} ${item.season} ${item.episode}`;
  const before = (await immich.items({ config })).items.map(line);
  assert.ok(before.every((entry) => entry.startsWith(`${SCOPE}:`)), "an install from before keeps the ids it had");
  t.mock.restoreAll();
  // Another host of the same length, so the recorded server above answers it too.
  const moved = { ...config, server: "192.168.88.245:18602" };
  const { album, search } = await server(t, { download: true });
  t.mock.restoreAll();
  const [albums, , , refused] = await Promise.all(
    ["albums.json", "album.json", "search-metadata.json", "original-without-asset-download.json"].map(fixture));
  t.mock.method(globalThis, "fetch", async (link) => {
    assert.ok(link.startsWith("http://192.168.88.245:18602/api"), link);
    const path = link.slice(API.length);
    const body = { "/albums": albums, [`/albums/${album.id}`]: album, "/search/metadata": search }[path];
    if (body) return { ok: true, status: 200, json: async () => body };
    if (path.endsWith("/original")) return { ok: true, status: 206 };
    return { ok: false, status: refused.status, json: async () => refused.body };
  });
  const after = (await immich.items({ config: moved })).items.map(line);
  assert.deepEqual(after, before);
});
