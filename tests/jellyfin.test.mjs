import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Answers recorded from Jellyfin 12.4.0 (2026-12-06), trimmed to the fields the addon reads: a
// Movies library whose Big Buck Bunny and Sintel are in the collection "Blender", Sintel in two
// versions (1080p and 360p), and a Shows library with a file holding S01E02-E03.
const { default: jellyfin } = await import(process.env.REX_TEST_JELLYFIN_SOURCE || "../addons/jellyfin/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/jellyfin/${name}`, import.meta.url), "utf8"));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

const SERVER = "192.168.88.244:18603";
const BASE = `http://${SERVER}`;
const SCOPE = hash("sha256", BASE);
const config = { server: SERVER, token: "test-token", libraries: [] };

function memory() {
  const state = new Map();
  return {
    state,
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, value)),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

async function server(t) {
  const [folders, collapsed, movies, shows, series] = await Promise.all(
    ["mediafolders.json", "movies-items-collapsed.json", "movies-items.json", "shows-items.json", "series.json"].map(fixture));
  const id = (name) => folders.Items.find((item) => item.Name === name).Id;
  t.mock.method(globalThis, "fetch", async (link, options) => {
    assert.equal(options.headers.Authorization, 'MediaBrowser Token="test-token"');
    const url = new URL(link);
    const query = url.searchParams;
    let body = { Items: [], TotalRecordCount: 0 };
    if (url.pathname === "/Library/MediaFolders") body = folders;
    else if (url.pathname === "/Items" && query.get("Ids")) body = series;
    else if (url.pathname === "/Items" && query.get("ParentId") === id("Movies")) {
      // Jellyfin folds a collection's films into the collection unless asked not to.
      body = query.get("CollapseBoxSetItems") === "false" ? movies : collapsed;
    } else if (url.pathname === "/Items" && query.get("ParentId") === id("Shows")) body = shows;
    return { ok: true, status: 200, json: async () => body };
  });
}

async function sync(ctx = {}) {
  const items = [];
  let cursor;
  do {
    const page = await jellyfin.items({ config, cursor, ...ctx });
    items.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return items;
}

test("Jellyfin lists films that are in a collection", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const items = await sync();
  const films = items.filter((item) => item.kind === "movie").map((item) => item.display.title);
  assert.deepEqual([...new Set(films)].sort(), ["Big Buck Bunny", "Elephants Dream", "Home Clip", "Sintel"]);
  const bunny = items.find((item) => item.display.title === "Big Buck Bunny");
  // The same id and path the addon gave this film before it was in a collection.
  assert.equal(bunny.id, `${SCOPE}:0c19a6f54d50d8bbbba00f8f4325de45:0c19a6f54d50d8bbbba00f8f4325de45`);
  assert.equal(bunny.path, `jellyfin-movies/${SCOPE}/0c19a6f54d50d8bbbba00f8f4325de45.mkv`);
});

test("Jellyfin sends the last episode of a file that holds several", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const episodes = (await sync()).filter((item) => item.kind === "episode");
  const double = episodes.find((item) => item.display.title === "Episode 2 / Episode 3");
  assert.deepEqual([double.season, double.episode, double.episode_end], [1, 2, 3]);
  assert.equal(episodes.find((item) => item.display.title === "Episode 1").episode_end, undefined);
});

test("Jellyfin sends each other version as its own item, the first keeping its id and path", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const sintel = (await sync()).filter((item) => item.display.title === "Sintel");
  assert.equal(sintel.length, 2);
  const [first, second] = sintel;
  assert.equal(first.id, `${SCOPE}:caa4ab6504e352396ce27a3fdc291d57:caa4ab6504e352396ce27a3fdc291d57`);
  assert.equal(first.path, `jellyfin-movies/${SCOPE}/caa4ab6504e352396ce27a3fdc291d57.mkv`);
  assert.equal(first.release, undefined);
  assert.equal(second.id, `${SCOPE}:caa4ab6504e352396ce27a3fdc291d57:da186af084246d41e6381e67ada3fa40`);
  assert.notEqual(second.path, first.path);
  assert.ok(second.release, "another version needs a release of its own to become a version, not a row");
  assert.deepEqual(second.ids, first.ids);
  const opened = jellyfin.open(second.id, { config });
  assert.equal(new URL(opened.url).searchParams.get("MediaSourceId"), "da186af084246d41e6381e67ada3fa40");
});

// Changed deliberately (2026-12-06): 1.1.0 deleted every key the last sync didn't write, on its
// last page. When rex refused that sync as removing more than half, it kept showing the titles,
// and their pictures answered 404 (Jellyfin 12.0.0, 50 of 72 films gone). A key now goes once no
// sync has listed it for 30 days.
test("Jellyfin keeps the artwork of a title rex may still show, and forgets it after 30 days", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const day = 24 * 60 * 60 * 1000;
  storage.set("artwork:left-yesterday", { scope: SCOPE, id: "0c19a6f54d50d8bbbba00f8f4325de45", tag: "a", sync: Date.now() - day });
  storage.set("artwork:left-long-ago", { scope: SCOPE, id: "0c19a6f54d50d8bbbba00f8f4325de45", tag: "b", sync: Date.now() - 31 * day });
  storage.set("artwork:from-1.0.0", { scope: SCOPE, id: "0c19a6f54d50d8bbbba00f8f4325de45", tag: "c" });
  const items = await sync({ artwork_url: "http://host/.artwork/" });
  const used = new Set(items.flatMap((item) => [item.display.thumb, item.display.show?.poster]).filter(Boolean)
    .map((link) => `artwork:${link.split("/").at(-1)}`));
  assert.ok(used.size > 0);
  assert.deepEqual(storage.keys("artwork:"), [...used, "artwork:left-yesterday", "artwork:from-1.0.0"].sort());
  assert.ok(jellyfin.artwork("left-yesterday", { config }), "the picture still answers");
});

// Every id held a hash of the address as typed: reaching the same server at another address
// (Jellyfin 12.0.0 behind a forwarder on another port) replaced all 72 titles in rex, their watch
// state left on rows in the trash. The address an install first synced is kept as its key.
test("Jellyfin keeps every id when the server's address changes", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const before = (await sync()).map((item) => `${item.id} ${item.path}`);
  assert.ok(before.every((line) => line.startsWith(`${SCOPE}:`)), "an install from before keeps the ids it had");
  const moved = { ...config, server: "https://jellyfin.example.lan:8920/" };
  const after = [];
  let cursor;
  do {
    const page = await jellyfin.items({ config: moved, cursor });
    after.push(...page.items.map((item) => `${item.id} ${item.path}`));
    cursor = page.next;
  } while (cursor);
  assert.deepEqual(after, before);
  assert.match(jellyfin.open(before[0].split(" ")[0], { config: moved }).url, /^https:\/\/jellyfin\.example\.lan:8920\/Videos\//);
});

// Recorded from Jellyfin 12.0.0 on 2026-12-06: a home film in two versions that Jellyfin found no
// ids for. Its second version was left out with no word.
test("Jellyfin says which versions it left out for lacking ids", async (t) => {
  const [folders, films] = await Promise.all(["mediafolders.json", "movies-items-versions-without-ids.json"].map(fixture));
  const movies = folders.Items.find((item) => item.Name === "Movies").Id;
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    const body = url.pathname === "/Library/MediaFolders" ? folders
      : url.searchParams.get("ParentId") === movies ? films : { Items: [], TotalRecordCount: 0 };
    return { ok: true, status: 200, json: async () => body };
  });
  globalThis.storage = memory();
  const warnings = [];
  let cursor;
  do {
    const page = await jellyfin.items({ config, cursor });
    warnings.push(...(page.warnings ?? []));
    cursor = page.next;
  } while (cursor);
  assert.deepEqual(warnings, ["Zzqx Family Picnic (2011): 1 other version left out, as Jellyfin has no TMDB, TVDB or IMDb id for it"]);
});
