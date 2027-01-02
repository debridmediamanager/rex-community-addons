import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: trailers } = await import(process.env.REX_TEST_TRAILERS_RECAPS_SOURCE || "../addons/trailers-recaps/main.js");
const fixture = async (name, folder = "trailers-recaps") => JSON.parse(await readFile(new URL(`./fixtures/${folder}/${name}`, import.meta.url), "utf8"));

function rig(t, answers) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname.replace(/^\/3\//, "").replace(/\/videos$/, "");
    if (!answers[path]) throw new Error(`unexpected fetch ${url}`);
    return { ok: true, status: 200, json: async () => answers[path] };
  });
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
  // YouTube 1.3.0: playVideo() refuses an empty id at once.
  globalThis.addons = { call: async (id, name, key) => {
    if (!key) throw new Error("YouTube: Give a YouTube video ID");
    return { url: `https://example.googlevideo.com/${key}.mp4` };
  } };
}

const config = (titles) => ({ config: { token: "fixture", language: "en-US", titles } });

test("a film or season without an official Trailer gets its official Teaser", async (t) => {
  const film = await fixture("tmdb-his-girl-friday-videos.json");
  const season = await fixture("tmdb-breaking-bad-s5-videos.json");
  rig(t, { "movie/3085": film, "tv/1396/season/5": season });
  const items = await trailers.items(config(["movie 3085", "show 1396 season 5"]));
  const teaser = film.results.find((video) => video.official && video.type === "Teaser");
  assert.deepEqual(items.map((item) => [item.id, item.extra_type]), [
    [`movie-3085-title-${teaser.key}`, "trailer"], [`show-1396-5-${season.results[0].key}`, "trailer"],
  ]);
});

test("a recap named in French is found, though its last letter is no ASCII word character", async (t) => {
  // TMDB's French list for Game of Thrones season 2, its recap renamed as a French channel names
  // one and typed as a Featurette: no recorded TMDB answer has a French "résumé".
  const answer = await fixture("tmdb-game-of-thrones-s2-videos-fr.json");
  const recap = answer.results.find((video) => video.type === "Recap");
  Object.assign(recap, { type: "Featurette", name: "Game of Thrones - Saison 2 - Résumé" });
  rig(t, { "tv/1399/season/2": answer });
  const items = await trailers.items(config(["show 1399 season 2"]));
  assert.deepEqual(items.find((item) => item.extra_type === "featurette")?.id, `show-1399-2-${recap.key}`);
});

test("an extra keeps its id when TMDB lists the videos in another order", async (t) => {
  const answer = await fixture("tmdb-inception-videos.json", "discovery");
  rig(t, { "movie/27205": answer });
  const [before] = await trailers.items(config(["movie 27205"]));
  answer.results.reverse();
  const [after] = await trailers.items(config(["movie 27205"]));
  assert.equal(after.id, before.id);
});

test("an older YouTube addon without playVideo() is named as what to update", async (t) => {
  rig(t, { "movie/27205": await fixture("tmdb-inception-videos.json", "discovery") });
  // What rex-addons 0.11 throws for YouTube 1.2.1 (measured 2026-12-07).
  globalThis.addons = { call: async (id, name) => { throw new Error(`YouTube exports no ${name}()`); } };
  await assert.rejects(() => trailers.items(config(["movie 27205"])), /Update the YouTube addon to 1\.3\.0 or newer/);
  await assert.rejects(() => trailers.open("movie-27205-title-JE9z-gy4De4"), /Update the YouTube addon to 1\.3\.0 or newer/);
});

test("a trailer probed by this addon plays at the best quality, one it couldn't probe as rex-addons probed it", async (t) => {
  const answer = await fixture("tmdb-inception-videos.json", "discovery");
  rig(t, { "movie/27205": answer });
  const calls = [];
  const call = globalThis.addons.call;
  globalThis.addons.call = async (...args) => { calls.push(args); return call(...args); };
  globalThis.ffprobe = async () => ({ format: { format_name: "hls" }, streams: [{ codec_type: "video", height: 1080 }] });
  const [item] = await trailers.items(config(["movie 27205"]));
  assert.equal(item.media_info.format.format_name, "hls");
  await trailers.open(item.id);
  assert.deepEqual(calls.at(-1), ["youtube", "playVideo", item.id.slice(-11), { quality: "best" }]);
  rig(t, { "movie/27205": answer });
  globalThis.ffprobe = async () => { throw new Error("ffprobe: the stream could not be read"); };
  const [unprobed] = await trailers.items(config(["movie 27205"]));
  assert.equal(unprobed.media_info, undefined);
  const seen = [];
  globalThis.addons.call = async (...args) => { seen.push(args); return {}; };
  await trailers.open(unprobed.id);
  assert.deepEqual(seen, [["youtube", "playVideo", unprobed.id.slice(-11)]]);
});

test("a missing, disabled or signed-out YouTube addon fails the sync with the reason, so rex keeps the extras", async (t) => {
  rig(t, { "movie/27205": await fixture("tmdb-inception-videos.json", "discovery") });
  // What rex-addons throws for each (App::call_export).
  for (const message of ["the addon youtube is not installed: install it and sign in to it first",
    "YouTube is disabled: enable it first", "sign in to YouTube first"]) {
    globalThis.addons = { call: async () => { throw new Error(message); } };
    await assert.rejects(() => trailers.items(config(["movie 27205"])), { message });
  }
});

test("a YouTube sign-out in the middle of a sync fails it with the reason, so rex keeps the extras", async (t) => {
  rig(t, { "movie/27205": await fixture("tmdb-inception-videos.json", "discovery") });
  globalThis.addons = { call: async (id, name, video) => { throw new Error(video ? "sign in to YouTube first" : "Give a YouTube video ID"); } };
  await assert.rejects(() => trailers.items(config(["movie 27205"])), { message: "sign in to YouTube first" });
});
