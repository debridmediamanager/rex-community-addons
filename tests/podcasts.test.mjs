import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: podcasts } = await import(process.env.REX_TEST_PODCASTS_SOURCE || "../addons/podcasts/main.js");

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

// The Accidental Tech Podcast's feed, recorded for rex-addons' tests and cut to a few episodes.
const FEED = "https://atp.fm/rss";
async function rig(t) {
  const xml = await readFile(new URL("./fixtures/podcasts/atp.xml", import.meta.url), "utf8");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, FEED);
    return { ok: true, status: 200, url, headers: {}, text: async () => xml };
  });
  const state = new Map();
  globalThis.storage = { get: (key) => state.get(key), set: (key, value) => state.set(key, structuredClone(value)) };
}

test("an entry that is no feed link is left out with a warning, and the other podcasts stay", async (t) => {
  await rig(t);
  const answer = await podcasts.items({ config: { feeds: [FEED, "https://me:secret@example.com/rss", "atp.fm"], count: 2 }, last_sync: null });
  assert.equal(answer.items.length, 2);
  assert.deepEqual(answer.warnings, [2, 3].map((at) => `Podcast RSS feed link ${at} is not an HTTP or HTTPS link to a public feed; left out`));
  // Trying again sooner would not mend a link.
  assert.equal(answer.sync_again_in, undefined);
});

test("with no feed link at all the sync says what is wrong", async (t) => {
  await rig(t);
  await assert.rejects(() => podcasts.items({ config: { feeds: ["atp.fm"], count: 2 }, last_sync: null }), /feed link 1 is not an HTTP or HTTPS link/);
});
