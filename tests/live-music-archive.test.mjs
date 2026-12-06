import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: addon } = await import(process.env.REX_TEST_ARCHIVE_SOURCE || "../addons/live-music-archive/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/archive-${name}.json`, import.meta.url), "utf8"));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

test("artist search matches the creator and skips restricted FLAC files", async (t) => {
  const search = await fixture("grateful-dead-search");
  const concert = await fixture("soldier-field");
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    if (url.pathname === "/advancedsearch.php") return { ok: true, json: async () => search };
    assert.equal(url.pathname, "/metadata/gd1995-07-09.127735.nick.flac16");
    return { ok: true, json: async () => concert };
  });
  const items = await addon.items({ config: { artists: ["Grateful Dead"], concerts: [], count: 1 } });
  assert.deepEqual(items.map((item) => item.display.title), ["Touch Of Grey", "Little Red Rooster"]);
  assert.ok(items.every((item) => item.path.endsWith(".mp3")));
});

test("MP3 derivatives inherit the original recording's titles", async (t) => {
  const concert = await fixture("capital-centre");
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => concert }));
  const items = await addon.items({
    config: { artists: [], concerts: ["gd1979-11-08.180070.aud.stiegler.matthes.carbonetta.sirmick.flac1644"], count: 1 },
  });
  assert.deepEqual(items.map((item) => item.display.title), ["New Minglewood Blues", "Stagger Lee"]);
});
