import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: nasa } = await import(process.env.REX_TEST_NASA_SOURCE || "../addons/nasa/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/nasa/${name}`, import.meta.url), "utf8"));
const sha = (value) => createHash("sha256").update(value).digest("hex");

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

function memory() {
  const state = new Map();
  globalThis.storage = {
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, value)),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
  return state;
}

/** NASA's video search as it answered (2026-12-06), by topic. */
async function search(t) {
  const answers = {
    Artemis: await fixture("search-artemis.json"),
    "International Space Station": await fixture("search-international-space-station.json"),
  };
  t.mock.method(globalThis, "fetch", async (link) => {
    const answer = answers[new URL(link).searchParams.get("q")];
    assert.ok(answer, link);
    return { ok: true, json: async () => answer };
  });
}

test("a video NASA captions in WebVTT offers its captions", async (t) => {
  memory();
  await search(t);
  await nasa.items({ config: { topics: ["International Space Station"], count: 12 } });
  const id = "KSC-20150715-MH-ISS01_0003-ISS_Project_VEG-01B-3262103";
  const key = sha(id);
  const found = await nasa.subtitles({ languages: ["en"], filename: `nasa-${key}.mp4` });
  assert.deepEqual(found, [{ id: key, lang: "en", provider: "NASA", format: "vtt" }]);
  assert.equal((await nasa.subtitle(key)).url,
    `https://images-assets.nasa.gov/video/${encodeURIComponent(id)}/${encodeURIComponent(id)}.vtt`);
});

test("the poster is NASA's large still, not the 300x168 preview", async (t) => {
  memory();
  await search(t);
  const items = await nasa.items({ config: { topics: ["Artemis"], count: 12 } });
  const origins = items.find((item) => item.id === "Artemis Origins");
  assert.equal(origins.display.thumb, "https://images-assets.nasa.gov/video/Artemis%20Origins/Artemis%20Origins~large.jpg");
});

test("titles are trimmed", async (t) => {
  memory();
  await search(t);
  const items = await nasa.items({ config: { topics: ["Artemis"], count: 12 } });
  assert.equal(items.find((item) => item.id === "ARTEMIS II Mission Recap_ANB_V3").display.title, "Artemis II Moon Mission Complete!");
});

test("captions of videos no longer listed are forgotten", async (t) => {
  const state = memory();
  await search(t);
  await nasa.items({ config: { topics: ["Artemis"], count: 12 } });
  const items = await nasa.items({ config: { topics: ["International Space Station"], count: 12 } });
  const listed = new Set(items.map((item) => `caption:${sha(item.id)}`));
  const left = [...state.keys()].filter((key) => key.startsWith("caption:") && !listed.has(key));
  assert.deepEqual(left, []);
});
