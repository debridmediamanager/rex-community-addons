import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import watchlists from "../addons/watchlists/main.js";
import trailers from "../addons/trailers-recaps/main.js";
import subtitles from "../addons/subtitle-finder/main.js";
import stremio from "../addons/stremio/main.js";
import sports from "../addons/sports-highlights/main.js";

// Each test starts with the addon storage rex-addons gives every addon, empty.
test.beforeEach(() => {
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, value), delete: (key) => saved.delete(key) };
});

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

test("Trakt numeric links load the ordered public list", async (t) => {
  const scanned = await fixture("trakt-top-rated");
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    assert.equal(new URL(url).pathname, "/lists/2142753/items");
    assert.equal(headers["trakt-api-version"], "2");
    return { ok: true, headers: {}, json: async () => scanned };
  });
  const [list] = await watchlists.collections({ config: { lists: ["Top rated | https://app.trakt.tv/lists/2142753"], trakt_id: "fixture", limit: 2 } });
  assert.deepEqual(list.items.map((row) => row.ids.imdb), scanned.map((row) => row.movie.ids.imdb));
});

test("Simkl reports a subscription requirement for its documented HTTP 200 refusal", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true, json: async () => ({ error: "premium_only", item: { title: "Silo" } }),
  }));
  const config = { lists: ["TV | https://simkl.com/lists/123"], simkl_id: "fixture", simkl_token: "fixture", limit: 2 };
  await assert.rejects(() => watchlists.collections({ config }), /requires a PRO or VIP account/);
});

test("TMDB trailer metadata generates one external-ID extra and delegates playback", async (t) => {
  const answer = await fixture("tmdb-inception-videos");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).pathname, "/3/movie/27205/videos");
    return { ok: true, json: async () => answer };
  });
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, value) };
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

test("Sports Highlights keeps one video when it appears in two official playlists", async (t) => {
  const previous = globalThis.addons;
  const calls = [];
  globalThis.addons = { call: async (id, method, ...args) => {
    calls.push([id, method, ...args]);
    if (method === "playVideo") return { url: "https://example.googlevideo.com/video.mp4" };
    return { title: "League highlights", videos: [{ id: "AbCd0123456", title: "Match highlights" }] };
  } };
  t.after(() => { globalThis.addons = previous; });
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, value) };
  const [video, ...rest] = await sports.items({ config: {
    playlists: ["Team highlights | https://www.youtube.com/playlist?list=PLabcdefghij", "PLklmnopqrst"], count: 8,
  } });
  assert.deepEqual(rest, []);
  assert.deepEqual(video.collections, ["Team highlights", "League highlights"]);
  assert.deepEqual(await sports.open(video.id), { url: "https://example.googlevideo.com/video.mp4" });
  assert.deepEqual(calls, [
    ["youtube", "playlistVideos", "PLabcdefghij", 8], ["youtube", "playlistVideos", "PLklmnopqrst", 8],
    // The addon's own probe (no ffprobe here, so it fails), then the play as rex-addons probed it.
    ["youtube", "playVideo", "AbCd0123456", { quality: "best" }], ["youtube", "playVideo", "AbCd0123456"],
  ]);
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
  const ctx = { config: { subdl_key: "fixture" } };
  const answer = await subtitles.subtitles({ type: "episode", imdb: "tt12345", season: 1, episode: 2, languages: ["eng"] }, ctx);
  assert.deepEqual(answer.map(({ id }) => id), ["subdl:3197651/file456"]);
  assert.deepEqual(subtitles.subtitle(answer[0].id, ctx), {
    url: "https://dl.subdl.com/subtitle/3197651/file456", headers: { "X-API-Key": "fixture" },
  });
});

test("SubDL offers results whose download links carry an API key in the query", async (t) => {
  const recorded = await fixture("subdl-his-girl-friday-search");
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => recorded }));
  const ctx = { config: { subdl_key: "fixture" } };
  const [answer] = await subtitles.subtitles({ type: "movie", imdb: "tt0032599", languages: ["en"] }, ctx);
  const file = recorded.subtitles[0].unpack_files[0];
  const path = file.url.split("?")[0];
  assert.equal(answer.id, `subdl:${path.slice(10)}`);
  assert.deepEqual(subtitles.subtitle(answer.id, ctx), {
    url: `https://dl.subdl.com${path}`, headers: { "X-API-Key": "fixture" },
  });
});

test("SubSource looks up the requested season by IMDb before listing that episode's subtitles", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    const request = new URL(url);
    assert.equal(headers["X-API-Key"], "fixture");
    if (request.pathname === "/api/v1/movies/search") {
      assert.deepEqual(Object.fromEntries(request.searchParams), { searchType: "imdb", imdb: "tt0903747", season: "2" });
      return { ok: true, json: async () => ({ data: [{ movieId: 31, season: 1 }, { movieId: 32, season: 2 }] }) };
    }
    assert.equal(request.pathname, "/api/v1/subtitles");
    assert.deepEqual(Object.fromEntries(request.searchParams), { movieId: "32", language: "english", limit: "30", seasonNumber: "2", episodeNumber: "3" });
    return { ok: true, json: async () => ({ data: [{ subtitleId: 428, releaseInfo: ["S02E03"], hearingImpaired: true }] }) };
  });
  const ctx = { config: { subsource_key: "fixture" } };
  const [answer] = await subtitles.subtitles({ type: "episode", imdb: "tt0903747", season: 2, episode: 3, languages: ["en"] }, ctx);
  assert.equal(answer.id, "subsource:428");
  assert.equal(answer.hi, true);
  assert.deepEqual(subtitles.subtitle(answer.id, ctx), {
    url: "https://api.subsource.net/api/v1/subtitles/428/download", headers: { "X-API-Key": "fixture" },
  });
});

test("Stremio anime uses its native episode ID, including season zero", async (t) => {
  const saved = new Map();
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = decodeURIComponent(new URL(url).pathname);
    const content = {
      "/manifest.json": {
        id: "fixture", types: ["anime"], idPrefixes: ["kitsu:"],
        catalogs: [{ type: "anime", id: "popular" }], resources: ["meta", "stream"],
      },
      "/catalog/anime/popular.json": {
        metas: [{ id: "kitsu:1", imdb_id: "tt12345", name: "Example anime" }],
      },
      "/meta/anime/kitsu:1.json": { meta: { videos: [
        { id: "kitsu:1:bonus", season: 0, number: 2, title: "Special" },
        { id: "kitsu:1:unknown", season: null, number: 1 },
      ] } },
      "/stream/anime/kitsu:1:bonus.json": { streams: [{ url: "https://fixture.test/special.mp4" }] },
    }[path];
    if (path === "/special.mp4") {
      return { status: 206, url, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/2097152" } };
    }
    assert.ok(content, path);
    return { ok: true, json: async () => content };
  });
  const previous = globalThis.storage;
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, value), keys: () => [] };
  t.after(() => { globalThis.storage = previous; });
  const ctx = { config: { addons: ["https://fixture.test"] } };
  const [special, ...rest] = await stremio.items(ctx);
  assert.deepEqual(rest, []);
  assert.deepEqual([special.season, special.episode], [0, 2]);
  assert.deepEqual(await stremio.open(special.id, ctx), { url: "https://fixture.test/special.mp4" });
});
