import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Answers recorded from Navidrome 0.65.0 (2026-12-06), trimmed: three albums, one of them two WMA
// files, and the playlist "My Mix" it imported from an M3U.
const { default: navidrome } = await import(process.env.REX_TEST_NAVIDROME_SOURCE || "../addons/navidrome/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/navidrome/${name}`, import.meta.url), "utf8"));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");
globalThis.crypto ??= {};
globalThis.crypto.randomUUID ??= randomUUID;

const server = "192.168.88.244:18604";
const password = { server, username: "admin", password: "secret-password", playlists: true };
const apiKey = { server, api_key: "nds_testkey", playlists: true };

function memory() {
  const state = new Map();
  return {
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, value)),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

async function serve(t) {
  const [list, playlists, playlist, ...albums] = await Promise.all(
    ["getAlbumList2.json", "getPlaylists.json", "getPlaylist.json", "getAlbum-night-songs.json", "getAlbum-wma-album.json", "getAlbum-opus-album.json"].map(fixture));
  const byId = new Map(albums.map((answer) => [answer["subsonic-response"].album.id, answer]));
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    const method = url.pathname.match(/\/rest\/(\w+)\.view$/)[1];
    assert.ok(url.searchParams.get("apiKey") || url.searchParams.get("t"), "every request signs in");
    const body = { getAlbumList2: list, getPlaylists: playlists, getPlaylist: playlist, getAlbum: byId.get(url.searchParams.get("id")) }[method];
    assert.ok(body, `no answer for ${method}`);
    return { ok: true, status: 200, json: async () => body };
  });
}

async function sync(config, ctx = {}) {
  const pages = [];
  let cursor;
  do {
    const page = await navidrome.items({ config, cursor, ...ctx });
    pages.push(page);
    cursor = page.next;
  } while (cursor);
  return pages;
}

const ids = (pages) => pages.flatMap((page) => page.items.map((item) => `${item.id} ${item.path}`)).sort();

test("Navidrome keeps every id when switching from a password to an API key", async (t) => {
  await serve(t);
  globalThis.storage = memory();
  const before = ids(await sync(password));
  assert.equal(before.length, 8);
  const after = ids(await sync(apiKey));
  assert.deepEqual(after, before);
  const [first] = before[0].split(" ");
  assert.doesNotThrow(() => navidrome.open(first, { config: apiKey }));
});

test("Navidrome lists WMA tracks, which rex takes as audio", async (t) => {
  await serve(t);
  globalThis.storage = memory();
  const pages = await sync(password);
  const wma = pages.flatMap((page) => page.items).filter((item) => item.path.endsWith(".wma"));
  assert.equal(wma.length, 2);
  assert.deepEqual(pages.flatMap((page) => page.warnings ?? []), []);
});

test("Navidrome says which tracks it left out for their format", async (t) => {
  await serve(t);
  globalThis.storage = memory();
  // The WMA album as if its files were Musepack, which rex can't take from the addon.
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (link) => {
    const answer = await fetch(link);
    const body = await answer.json();
    return { ...answer, json: async () => JSON.parse(JSON.stringify(body).replaceAll('"suffix":"wma"', '"suffix":"mpc"')) };
  });
  const warnings = (await sync(password)).flatMap((page) => page.warnings ?? []);
  assert.deepEqual(warnings, ["WMA Band - WMA Album: 2 .mpc files left out, a format rex cannot take from this addon"]);
});

// Changed deliberately (2026-12-06): 1.2.0 deleted every cover the last sync didn't list, also when
// rex refused that sync and kept the albums. A cover now goes once no sync has used it for 30 days.
test("Navidrome keeps a cover rex may still show, and forgets it after 30 days", async (t) => {
  await serve(t);
  globalThis.storage = memory();
  const day = 24 * 60 * 60 * 1000;
  const pages = await sync(password, { artwork_url: "http://host/.artwork/" });
  const used = [...new Set(pages.flatMap((page) => page.items.map((item) => item.display.album.poster)).filter(Boolean))]
    .map((link) => `artwork:${link.split("/").at(-1)}`);
  assert.equal(used.length, 1);
  const { scope } = storage.get(used[0]);
  storage.set("artwork:left-yesterday", { scope, id: "al-old_0", sync: Date.now() - day });
  storage.set("artwork:renamed-long-ago", { scope, id: "al-older_0", sync: Date.now() - 31 * day });
  await sync(password, { artwork_url: "http://host/.artwork/" });
  assert.deepEqual(storage.keys("artwork:"), [...used, "artwork:left-yesterday"].sort());
  assert.ok(navidrome.artwork("left-yesterday", { config: password }), "the cover still answers");
});

// Every id held a hash of the address as typed: a new address for the same server replaced every
// track in rex. The key an install first synced with is kept, also from 1.2.0's scope:<address>.
test("Navidrome keeps every id when the server's address changes", async (t) => {
  await serve(t);
  globalThis.storage = memory();
  const before = ids(await sync(password));
  const legacy = hash("sha256", `http://${server}\nadmin`);
  assert.ok(before.every((line) => line.startsWith(`${legacy}:`)), "an install from before keeps the ids it had");
  assert.deepEqual(ids(await sync({ ...password, server: "https://music.example.lan/navidrome/" })), before);
  // An install 1.2.0 synced, its key under scope:<address>, keeps it.
  globalThis.storage = memory();
  storage.set(`scope:http://${server}`, "from-1.2.0");
  assert.ok(ids(await sync(password)).every((line) => line.startsWith("from-1.2.0:")));
  assert.equal(storage.get("scope"), "from-1.2.0");
});
