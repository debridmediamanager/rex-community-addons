import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import watchlists from "../addons/watchlists/main.js";
import trailers from "../addons/trailers-recaps/main.js";
import subtitles from "../addons/subtitle-finder/main.js";

const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/discovery/${name}.json`, import.meta.url), "utf8"));

test("MDBList mixed response follows its cursor and keeps rank and external IDs", async (t) => {
  const scanned = await fixture("mdblist-apple-tv");
  let page = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const request = new URL(url);
    assert.equal(request.pathname, "/lists/adamosborne01/apple-tv-adam/items");
    if (page++ === 0) {
      assert.equal(request.searchParams.get("cursor"), null);
      return { ok: true, headers: {}, json: async () => ({ ...scanned, shows: scanned.shows.slice(0, 2) }) };
    }
    assert.equal(request.searchParams.get("cursor"), scanned.pagination.next_cursor);
    return { ok: true, headers: {}, json: async () => ({ ...scanned, shows: scanned.shows.slice(2), pagination: {} }) };
  });
  const [list] = await watchlists.collections({ config: { lists: ["My watchlist | https://mdblist.com/lists/adamosborne01/apple-tv-adam"], mdblist_key: "fixture", limit: 4 } });
  assert.equal(list.title, "My watchlist");
  assert.deepEqual(list.items.map((row) => row.ids.imdb), scanned.shows.map((row) => row.imdb_id));
  assert.ok(list.items.every((row) => row.kind === "show"));
});

test("TMDB trailer metadata generates one external-ID extra and delegates playback", async (t) => {
  const answer = await fixture("tmdb-inception-videos");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).pathname, "/3/movie/27205/videos");
    return { ok: true, json: async () => answer };
  });
  const [item] = await trailers.items({ config: { language: "en-US", token: "fixture", titles: ["movie 27205"] } });
  assert.equal(item.kind, "extra");
  assert.equal(item.extra_type, "trailer");
  assert.deepEqual(item.extra_for, { kind: "movie", ids: { tmdb: "27205" } });
  assert.ok(answer.results.some((row) => row.official && row.type === "Trailer" && item.id.endsWith(row.key)));
  globalThis.addons = { call: async (id, method, key) => {
    assert.equal(id, "youtube");
    assert.equal(method, "playVideo");
    assert.ok(item.id.endsWith(key));
    return { url: "https://example.googlevideo.com/video.mp4" };
  } };
  assert.deepEqual(await trailers.open(item.id), { url: "https://example.googlevideo.com/video.mp4" });
});

test("SubDL unpacked season archives only offer files for the exact episode", async (t) => {
  // SubDL's Search and Download API example shows the nested `unpack_files` response.
  t.mock.method(globalThis, "fetch", async (url) => {
    const request = new URL(url);
    assert.equal(request.searchParams.get("season_number"), "1");
    assert.equal(request.searchParams.get("episode_number"), "2");
    return { ok: true, json: async () => ({ subtitles: [{ season: 1, episode_from: 1, episode_end: 10, unpack_files: [
      { url: "/subtitle/3197651/file123", season: 1, episode: 1, language: "EN", format: "srt" },
      { url: "/subtitle/3197651/file456", season: 1, episode: 2, language: "EN", format: "srt" },
    ] }] }) };
  });
  const answer = await subtitles.subtitles({ type: "episode", imdb: "tt12345", season: 1, episode: 2, languages: ["eng"] }, { config: { subdl_key: "fixture" } });
  assert.deepEqual(answer.map(({ id }) => id), ["subdl:3197651/file456"]);
  assert.deepEqual(subtitles.subtitle(answer[0].id, { config: {} }), { url: "https://dl.subdl.com/subtitle/3197651/file456" });
});
