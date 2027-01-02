import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Answers recorded from Audiobookshelf 2.38.0 (2026-12-06), trimmed to the fields the addon
// reads: Persuasion, twelve MP3s whose ID3 titles are "Chapter N - The Part", and Tom Sawyer, one
// M4B with a cover and a description written as HTML.
const { default: abs } = await import(process.env.REX_TEST_AUDIOBOOKSHELF_SOURCE || "../addons/audiobookshelf/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/audiobookshelf/${name}`, import.meta.url), "utf8"));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

const config = { server: "192.168.88.244:18601", token: "test-key", libraries: [] };

function memory() {
  const state = new Map();
  return {
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, value)),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

async function server(t, change = (book) => book) {
  const [libraries, page, tom, persuasion] = await Promise.all(
    ["libraries.json", "items-page0.json", "item-tom-sawyer.json", "item-persuasion.json"].map(fixture));
  const books = new Map([tom, persuasion].map((book) => [book.id, change(book)]));
  t.mock.method(globalThis, "fetch", async (link, options) => {
    assert.equal(options.headers.Authorization, "Bearer test-key");
    const url = new URL(link);
    let body;
    if (url.pathname === "/api/libraries") body = libraries;
    else if (url.pathname.endsWith("/items")) body = page;
    else body = books.get(decodeURIComponent(url.pathname.split("/").at(-1)));
    assert.ok(body, `no answer for ${link}`);
    return { ok: true, status: 200, json: async () => body };
  });
}

async function sync(ctx = {}) {
  const items = [];
  let cursor;
  do {
    const page = await abs.items({ config, cursor, ...ctx });
    items.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return items;
}

test("Audiobookshelf titles tracks by their tags", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const tracks = (await sync()).filter((item) => item.display.album.title === "Persuasion");
  assert.equal(tracks.length, 12);
  assert.deepEqual(tracks.slice(0, 2).map((item) => item.display.title), ["Chapter 1 - The Part", "Chapter 2 - The Part"]);
});

test("Audiobookshelf summaries are plain text", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const [tom] = (await sync()).filter((item) => item.display.album.title === "Tom Sawyer");
  assert.equal(tom.display.album.summary, 'Tom & Huck run away. It\'s "great".');
});

test("Audiobookshelf strips HTML from a description when the server has no plain one", async (t) => {
  await server(t, (book) => {
    const copy = structuredClone(book);
    delete copy.media.metadata.descriptionPlain;
    if (copy.media.metadata.description) copy.media.metadata.description = `<p>${copy.media.metadata.description}</p><p>Two&#39;s &#x2014; company.</p>`;
    return copy;
  });
  globalThis.storage = memory();
  const [tom] = (await sync()).filter((item) => item.display.album.title === "Tom Sawyer");
  assert.equal(tom.display.album.summary, 'Tom & Huck run away. It\'s "great".\nTwo\'s — company.');
});

// Changed deliberately (2026-12-06): 1.0.1 deleted every cover the last sync didn't list, also
// when rex refused that sync and kept the books. A cover now goes once no sync has listed its book
// for 30 days.
test("Audiobookshelf keeps the cover of a book rex may still show, and forgets it after 30 days", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const day = 24 * 60 * 60 * 1000;
  const scope = hash("sha256", `http://${config.server}/api`);
  storage.set("artwork:left-yesterday", { scope, id: "gone", sync: Date.now() - day });
  storage.set("artwork:left-long-ago", { scope, id: "gone", sync: Date.now() - 31 * day });
  const items = await sync({ artwork_url: "http://host/.artwork/" });
  const used = [...new Set(items.map((item) => item.display.album.poster).filter(Boolean))].map((link) => `artwork:${link.split("/").at(-1)}`);
  assert.equal(used.length, 1);
  assert.deepEqual(storage.keys("artwork:"), [...used, "artwork:left-yesterday"].sort());
  assert.ok(abs.artwork("left-yesterday", { config }), "the cover still answers");
});

// Every id held a hash of the address as typed, so a new address for the same server replaced
// every track in rex. The address an install first synced is kept as its key.
test("Audiobookshelf keeps every id when the server's address changes", async (t) => {
  await server(t);
  globalThis.storage = memory();
  const scope = hash("sha256", `http://${config.server}/api`);
  const before = (await sync()).map((item) => `${item.id} ${item.path}`);
  assert.ok(before.every((line) => line.startsWith(`${scope}:`)), "an install from before keeps the ids it had");
  const moved = { ...config, server: "https://books.example.lan/" };
  const after = [];
  let cursor;
  do {
    const page = await abs.items({ config: moved, cursor });
    after.push(...page.items.map((item) => `${item.id} ${item.path}`));
    cursor = page.next;
  } while (cursor);
  assert.deepEqual(after, before);
  assert.match(abs.open(before[0].split(" ")[0], { config: moved }).url, /^https:\/\/books\.example\.lan\/api\/items\//);
});

// Recorded from Audiobookshelf 2.38.0 on 2026-12-06: a book of five files whose description has two
// paragraphs and a <br>. Its descriptionPlain runs them together ('"Mississippi".Second
// paragraphnew line'), and its WMA chapter was left out with no word.
test("Audiobookshelf keeps a description's paragraphs and lists WMA chapters", async (t) => {
  const [libraries, page, book] = await Promise.all(["libraries.json", "items-page0.json", "item-tom-sawyer-two-paragraphs.json"].map(fixture));
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    const body = url.pathname === "/api/libraries" ? libraries
      : url.pathname.endsWith("/items") ? { ...page, results: [{ id: book.id }], total: 1 } : book;
    return { ok: true, status: 200, json: async () => body };
  });
  globalThis.storage = memory();
  const tracks = await sync();
  assert.equal(tracks[0].display.album.summary,
    'Tom & Huck\'s adventures on the "Mississippi".\nSecond paragraph\nnew line — dash &bogus; �');
  assert.deepEqual(tracks.map((track) => track.path.split(".").at(-1)), ["mp3", "mp3", "m4a", "ogg", "wma"]);
  assert.equal(tracks.at(-1).display.title, "Chapter Five (wma)");
});

// The recorded five-file book with its second file renamed to AMR, which rex doesn't take.
test("Audiobookshelf says which files it left out, and the tracks after them leave no gap", async (t) => {
  const [libraries, page, book] = await Promise.all(["libraries.json", "items-page0.json", "item-tom-sawyer-two-paragraphs.json"].map(fixture));
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    const body = url.pathname === "/api/libraries" ? libraries
      : url.pathname.endsWith("/items") ? { ...page, results: [{ id: book.id }], total: 1 } : book;
    return { ok: true, status: 200, json: async () => body };
  });
  globalThis.storage = memory();
  const whole = (await abs.items({ config })).items;
  Object.assign(book.media.audioFiles[1].metadata, { filename: "02.amr", ext: ".amr" });
  const { items, warnings } = await abs.items({ config });
  assert.deepEqual(items.map((item) => item.track), [1, 2, 3, 4]);
  assert.deepEqual(items.map((item) => `${item.id} ${item.path}`), whole.filter((item) => item.track !== 2).map((item) => `${item.id} ${item.path}`));
  assert.equal(warnings?.length, 1);
  assert.match(warnings[0], /1 \.amr file left out, a format rex cannot take/);
});
