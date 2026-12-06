import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: addon } = await import(process.env.REX_TEST_LIBRIVOX_SOURCE || "../addons/librivox/main.js");
const fixture = async (name) => readFile(new URL(`./fixtures/librivox/${name}`, import.meta.url), "utf8");
const titles = (answer) => (Array.isArray(answer) ? answer : answer.items);

function memory() {
  const state = new Map();
  globalThis.storage = { get: (key) => state.get(key), set: (key, value) => state.set(key, value) };
}

/** LibriVox's catalogue as it answered (2026-12-06): pages by offset, then 404 past the last. */
function catalogue(t, pages) {
  t.mock.method(globalThis, "fetch", async (link) => {
    const offset = new URL(link).searchParams.get("offset");
    const body = pages[offset];
    if (body === undefined) {
      const missing = await fixture("not-found-404.json");
      return { ok: false, status: 404, json: async () => JSON.parse(missing) };
    }
    return { ok: true, status: 200, json: async () => JSON.parse(body) };
  });
}

test("a book whose sections start at 0 numbers its chapters from 1, each once", async (t) => {
  memory();
  catalogue(t, { 0: await fixture("common-sense-version-4.json") });
  const items = titles(await addon.items({ config: { title: "Common Sense, version 4", count: 1 }, last_sync: null }));
  assert.deepEqual(items.map((item) => item.track), [1, 2, 3, 4, 5, 6]);
  assert.equal(items[0].display.title, "Introduction");
});

test("HTML entities in chapter titles are decoded", async (t) => {
  memory();
  catalogue(t, { 0: await fixture("common-sense-version-4.json") });
  const items = titles(await addon.items({ config: { title: "Common Sense, version 4", count: 1 }, last_sync: null }));
  assert.equal(items[1].display.title,
    "Chapter I: Of the Origin & Design of Government in general, with concise Remarks on the English Constitution");
});

test("a 404 past the last page ends the list instead of failing the sync", async (t) => {
  memory();
  // Kafka has 13 books, one still being recorded: a full first page of 13 finds 12, and
  // LibriVox answers the next page, offset 13, with 404.
  catalogue(t, { 0: await fixture("kafka-limit-13-offset-0.json") });
  const items = titles(await addon.items({ config: { author: "Kafka", count: 13 }, last_sync: null }));
  assert.equal(new Set(items.map((item) => item.id.split("-")[1])).size, 12);
});

test("a search with no results is a warning, not a failed sync", async (t) => {
  memory();
  catalogue(t, {});
  const answer = await addon.items({ config: { author: "Franz Kafka", count: 5 }, last_sync: null });
  assert.deepEqual(answer.items, []);
  assert.match(answer.warnings[0], /No playable LibriVox books matched your settings/);
});
