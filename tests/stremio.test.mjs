import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: stremio } = await import(process.env.REX_TEST_STREMIO_SOURCE || "../addons/stremio/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/stremio/${name}`, import.meta.url), "utf8"));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

const KITSU = "https://anime-kitsu.strem.fun";
const CINEMETA = "https://v3-cinemeta.strem.io";
// A stream addon standing in for the person's own: one playable file per id it is asked for.
const STREAMS = "https://streams.example";
const STREAM_MANIFEST = { id: "streams", types: ["movie", "series", "anime"], idPrefixes: ["tt", "kitsu:"], resources: ["stream"], catalogs: [] };

function storing(t) {
  const saved = new Map();
  const previous = globalThis.storage;
  globalThis.storage = {
    get: (key) => saved.get(key), set: (key, value) => saved.set(key, value), delete: (key) => saved.delete(key),
    keys: (prefix = "") => [...saved.keys()].filter((key) => key.startsWith(prefix)),
  };
  t.after(() => { globalThis.storage = previous; });
  return saved;
}

/** fetch answering `routes` by URL (JSON), and Range probes of any other link as a 2 MiB video. */
function serving(t, routes) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    const path = decodeURIComponent(url);
    if (Object.hasOwn(routes, path)) return { ok: true, status: 200, url, headers: {}, json: async () => routes[path] };
    if (path.startsWith(`${STREAMS}/stream/`)) {
      const id = path.slice(path.lastIndexOf("/") + 1, -".json".length);
      return { ok: true, status: 200, url, headers: {}, json: async () => ({ streams: [{ url: `https://files.example/${id}.mkv`, name: "1080p" }] }) };
    }
    if (/^https?:\/\/(files\.example|distribution\.bbb3d|dn\d+\.us\.archive|archive\.org)/.test(url)) {
      return { ok: true, status: 206, url, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/4194304" } };
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return asked;
}

test("Kitsu seasons of one IMDb show each list their own episodes, and each plays its own stream", async (t) => {
  const kitsu = await fixture("kitsu-my-hero-academia.json");
  const routes = { [`${KITSU}/manifest.json`]: await fixture("kitsu-manifest.json"), [`${STREAMS}/manifest.json`]: STREAM_MANIFEST,
    [`${KITSU}/catalog/anime/kitsu-anime-trending.json`]: kitsu.catalog };
  for (const [id, meta] of Object.entries(kitsu.meta)) routes[`${KITSU}/meta/anime/${id}.json`] = meta;
  const asked = serving(t, routes);
  storing(t);
  const ctx = { config: { addons: [`${KITSU}/manifest.json`, `${STREAMS}/manifest.json`], catalogs: ["anime/kitsu-anime-trending"], limit: 200 } };
  const items = await stremio.items(ctx);
  const ids = items.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "no id twice");
  // Kitsu's three entries are IMDb seasons 1 (13 episodes), 2 (25) and 3 (25).
  const seasons = {};
  for (const item of items) seasons[item.season] = (seasons[item.season] ?? 0) + 1;
  assert.deepEqual(seasons, { 1: 13, 2: 25, 3: 25 });
  const first = items.find((item) => item.season === 1 && item.episode === 1);
  assert.equal(first.display.title, kitsu.meta["kitsu:11469"].meta.videos[0].title);
  const third = items.find((item) => item.season === 3 && item.episode === 1);
  assert.equal(third.display.title, kitsu.meta["kitsu:13881"].meta.videos[0].title);
  assert.deepEqual(await stremio.open(first.id, ctx), { url: "https://files.example/kitsu:11469:1.mkv" });
  assert.deepEqual(await stremio.open(third.id, ctx), { url: "https://files.example/kitsu:13881:1.mkv" });
  assert.ok(asked.includes(`${STREAMS}/stream/anime/${encodeURIComponent("kitsu:11469:1")}.json`));
});

test("Specials take only what the limit leaves after every series' regular episodes", async (t) => {
  const cinemeta = await fixture("cinemeta-series-top.json");
  const routes = { [`${STREAMS}/manifest.json`]: STREAM_MANIFEST, [`${CINEMETA}/manifest.json`]: await fixture("cinemeta-manifest.json"), [`${CINEMETA}/catalog/series/top.json`]: cinemeta.catalog };
  for (const [id, meta] of Object.entries(cinemeta.meta)) routes[`${CINEMETA}/meta/series/${id}.json`] = meta;
  serving(t, routes);
  storing(t);
  // What 1.0.3 took: each series' regular episodes in catalog order, until the limit.
  const regular = (limit) => cinemeta.catalog.metas.flatMap(({ id }) => cinemeta.meta[id].meta.videos
    .filter((video) => video.season > 0 && Number(video.episode ?? video.number) > 0)
    .sort((a, b) => a.season - b.season || Number(a.episode ?? a.number) - Number(b.episode ?? b.number))
    .map((video) => `st-com-linvo-cinemeta-series-top-${id}-${video.season}-${video.episode ?? video.number}`)).slice(0, limit);
  const sync = async (limit) => (await stremio.items({ config: { addons: [`${CINEMETA}/manifest.json`, `${STREAMS}/manifest.json`], catalogs: ["series/top"], limit } })).map((item) => item.id);
  assert.deepEqual(await sync(60), regular(60));
  const all = await sync(500);
  const specials = all.filter((id) => /-0-\d+$/.test(id));
  assert.ok(specials.length > 0);
  assert.deepEqual(all.slice(0, all.length - specials.length), regular(500));
});

test("Checking resolution under a cap skips labelled streams above it and plays one that fits", async (t) => {
  const recorded = await fixture("capcase-streams.json");
  const routes = { [`${STREAMS}/manifest.json`]: { ...STREAM_MANIFEST, id: "fixture.films", resources: ["catalog", "stream"],
    catalogs: [{ type: "movie", id: "fixture" }] },
  [`${STREAMS}/catalog/movie/fixture.json`]: { metas: [{ id: "tt0032599", type: "movie", name: "His Girl Friday", imdb_id: "tt0032599" }] },
  [`${STREAMS}/stream/movie/tt0032599.json`]: recorded };
  serving(t, routes);
  storing(t);
  // Heights ffprobe measured for these two files (Big Buck Bunny 1080p, His Girl Friday 480).
  const measured = [];
  globalThis.ffprobe = async (url) => {
    measured.push(url);
    return { streams: [{ codec_type: "video", height: url.includes("bbb_sunflower_1080p") ? 1080 : 480 }, { codec_type: "audio" }] };
  };
  const ctx = { config: { addons: [`${STREAMS}/manifest.json`], catalogs: ["movie/fixture"], limit: 1, max_resolution: 720, measure_streams: true } };
  const [film] = await stremio.items(ctx);
  assert.deepEqual(await stremio.open(film.id, ctx), { url: recorded.streams[3].url });
  assert.deepEqual(measured, [recorded.streams[3].url]);
});

test("Only an explicit streaming server can open a torrent. Preserve file index zero", async (t) => {
  const saved = storing(t);
  const answer = await fixture("public-domain-stream.json");
  saved.set("info", { film: { kind: "movie", sid: "tt0063350" } });
  saved.set("manifests", { [STREAMS]: STREAM_MANIFEST });
  const asked = serving(t, { [`${STREAMS}/stream/movie/tt0063350.json`]: answer });
  const config = { addons: [STREAMS] };
  await assert.rejects(stremio.open("film", { config }), /no stream addon/);
  assert.equal(asked.length, 1);
  config.streaming_server = "https://files.example";
  assert.deepEqual(await stremio.open("film", { config }), { url: `https://files.example/${answer.streams[0].infoHash}/0` });
  answer.streams = [{ infoHash: answer.streams[0].infoHash, sources: ["dht:a", "tracker:b"], fileMustInclude: ["s01 e01"] }];
  const link = new URL((await stremio.open("film", { config })).url);
  assert.ok(link.pathname.endsWith("/-1"));
  assert.deepEqual(link.searchParams.getAll("tr"), ["dht:a","tracker:b"]);
  assert.deepEqual(link.searchParams.getAll("f"), ["s01 e01"]);
});

test("Required catalog extras and paging stop at a repeated page", async (t) => {
  storing(t);
  const root = "https://films.example";
  const catalog = { type: "movie", id: "search", extra: [{name:"search",isRequired:true},{name:"skip"}] };
  const page = { metas: [{id:"tt0063350", name:"Night of the Living Dead"}] };
  const asked = serving(t, {
    [`${root}/manifest.json`]: { id:"cinema",types:["movie"],catalogs:[catalog],resources:["catalog","stream"] },
    [`${root}/catalog/movie/search/search=Night of.json`]: page,
    [`${root}/catalog/movie/search/search=Night of&skip=1.json`]: page,
  });
  const items = await stremio.items({config:{addons:[root],filters:["movie/search search=Night of"],pages:5}});
  assert.equal(items.length,1);
  assert.equal(asked.filter((url) => !url.includes("/stream/")).length,3);
  assert.ok(asked[1].includes("Night%20of"));
});

test("Only a configured resolver receives archive and NZB descriptors, without news accounts", async (t) => {
  const saved = storing(t);
  saved.set("info", { film: { kind: "movie", sid: "tt0063350" } });
  saved.set("manifests", { [STREAMS]: STREAM_MANIFEST });
  const streams = [
    { zipUrls: [["https://files.example/a.zip", 4194304]], fileIdx: 0 },
    { nzbUrl: "https://files.example/a.nzb", servers: ["ignored"], nzbServers: ["ignored"] },
    { externalUrl: "https://example.com/" },
  ];
  let sent;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.startsWith(STREAMS)) return {ok:true,json:async()=>({streams})};
    if (url === "https://resolver.example/open") {
      assert.equal(opts.method,"POST");
      sent = JSON.parse(opts.body);
      return {ok:true,json:async()=>({streams:[{url:"https://files.example/video.mp4"}]})};
    }
    return { status:206, url, headers:{"content-type":"video/mp4","content-range":"bytes 0-0/4194304"} };
  });
  const config={ addons:[STREAMS] };
  await assert.rejects(stremio.open("film",{config}), /no stream addon/);
  assert.equal(sent,undefined);
  config.resolver="https://resolver.example/open";
  assert.deepEqual(await stremio.open("film",{config}),{url:"https://files.example/video.mp4"});
  assert.deepEqual(sent.streams,[streams[0],{nzbUrl:streams[1].nzbUrl}]);
});

test("Create a single archive only at a trusted origin, reuse the engine session and preserve index zero", async (t) => {
  const saved = storing(t);
  saved.set("info", { film: { kind: "movie", sid: "tt0063350" } });
  saved.set("manifests", { [STREAMS]: STREAM_MANIFEST });
  const streams = [
    { zipUrls: [["file:///secret",1]] },
    { zipUrls: [["https://trusted.example@private.example/film.zip",1]] },
    { zipUrls: [["https://trusted.example/1",1],["https://trusted.example/2",1]] },
    { zipUrls: [["https://trusted.example/film.zip",3000000]], fileIdx:0, fileMustInclude:["orbit"] },
  ];
  let created=0;
  t.mock.method(globalThis,"fetch",async (url, opts) => {
    if (url.startsWith(STREAMS)) return {ok:true,json:async()=>({streams})};
    if (url==="http://engine.example/zip/create") {
      created++;
      assert.equal(opts.method,"POST");
      assert.deepEqual(JSON.parse(opts.body),{urls:["https://trusted.example/film.zip"],fileIdx:0,fileMustInclude:["orbit"]});
      return {ok:true,json:async()=>({key:"session-1"})};
    }
    assert.equal(url,"http://engine.example/zip/stream?key=session-1");
    return {status:206,url,headers:{"content-range":"bytes 0-0/2097152"}};
  });
  const config={addons:[STREAMS],archive_server:"http://engine.example",streaming_server:"http://torrent.example"};
  await assert.rejects(stremio.open("film",{config}), /no stream addon/);
  config.archive_origins=["https://trusted.example"];
  for(let i=0;i<2;i++) assert.equal((await stremio.open("film",{config})).url,"http://engine.example/zip/stream?key=session-1");
  assert.equal(created,1);
});

// A Stremio subtitle addon as OpenSubtitles v3 answers: ISO 639-2 codes, links on its own host.
// The link carries an account key in its path, as configured Stremio addons do.
const SUBS = "https://subs.example/key=SECRET123";
const SUBS_MANIFEST = { id: "subs", name: "Example subtitles", types: ["movie", "series"], idPrefixes: ["tt"], resources: ["subtitles"], catalogs: [] };
const SUBS_ANSWER = { subtitles: [
  { id: "1", url: "https://dl.subs.example/SECRET123/1.srt", lang: "eng" },
  { id: "2", url: "https://dl.subs.example/SECRET123/2.srt", lang: "pob" },
  { id: "3", url: "https://dl.subs.example/SECRET123/3.srt", lang: "spa" },
  { id: "4", url: "https://dl.subs.example/SECRET123/4.vtt", lang: "English" },
  { id: "5", url: "https://dl.subs.example/5.srt", lang: "Klingon-ish" },
  { id: "6", url: "ftp://dl.subs.example/6.srt", lang: "eng" },
  { id: "7", url: "https://user:pw@dl.subs.example/7.srt", lang: "eng" },
] };
const subtitleQuery = (extra) => ({ type: "movie", imdb: "tt0032599", languages: [], ...extra });

function subtitleRoutes(t, routes) {
  return serving(t, { [`${SUBS}/manifest.json`]: SUBS_MANIFEST, ...routes });
}

test("Subtitles stay off until turned on, and asking makes no request", async (t) => {
  const asked = subtitleRoutes(t, {});
  storing(t);
  assert.deepEqual(await stremio.subtitles(subtitleQuery(), { config: { addons: [`${SUBS}/manifest.json`] } }), []);
  assert.deepEqual(asked, []);
  assert.throws(() => stremio.subtitle("st" + "0".repeat(40), { config: { addons: [SUBS] } }), /turned off/);
});

test("A subtitle-only setup syncs no titles and fails no sync", async (t) => {
  subtitleRoutes(t, {});
  storing(t);
  assert.deepEqual(await stremio.items({ config: { addons: [`${SUBS}/manifest.json`], subtitles: true } }), []);
});

test("Subtitles for a title from any source: ids hide links and keys, languages are codes rex reads", async (t) => {
  const asked = subtitleRoutes(t, { [`${SUBS}/subtitles/movie/tt0032599.json`]: SUBS_ANSWER });
  storing(t);
  const config = { addons: [`${SUBS}/manifest.json`], subtitles: true };
  // No sync ran: the manifest is read within the search.
  const found = await stremio.subtitles(subtitleQuery({ languages: ["pt", "en"], hash: "8e245d9679d31e12", filename: "Private.Name.mkv" }), { config });
  assert.deepEqual(found.map((c) => c.lang), ["pt-BR", "en", "en"]);
  assert.deepEqual(found.map((c) => c.format), ["srt", "srt", "vtt"]);
  for (const candidate of found) {
    assert.match(candidate.id, /^st[a-f\d]{40}$/);
    assert.equal(candidate.provider, "Stremio · Example subtitles");
    assert.doesNotMatch(JSON.stringify(candidate), /SECRET|subs\.example/);
  }
  // Undeclared extras are never sent.
  assert.ok(asked.every((url) => !/videoHash|filename|Private/.test(url)));
  assert.deepEqual(stremio.subtitle(found[0].id, { config }), { url: "https://dl.subs.example/SECRET123/2.srt" });
  const all = await stremio.subtitles(subtitleQuery(), { config });
  assert.deepEqual(all.map((c) => c.lang), ["en", "pt-BR", "es", "en"]);
});

test("An identical OpenSubtitles URL on different releases gets distinct candidate IDs", async (t) => {
  // Public manifest and first English result for His Girl Friday, 2026-12-13. Download URL replaced.
  const { manifest, subtitles } = await fixture("opensubtitles-v3-tt0032599.json");
  const root = "https://opensubtitles-v3.strem.io";
  serving(t, {
    [`${root}/manifest.json`]: manifest,
    [`${root}/subtitles/movie/tt0032599.json`]: { subtitles },
  });
  storing(t);
  const config = { addons: [root], subtitles: true };
  const lookup = async (size) => (await stremio.subtitles(subtitleQuery({ size }), { config }))[0].id;
  const first = await lookup(734003200);
  assert.equal(first, await lookup(734003200));
  assert.notEqual(first, await lookup(1468006400));
  assert.throws(() => stremio.subtitle(first, { config: { ...config, subtitle_extras: true } }), /search again/);
});

test("A subtitle id found under other addon links is refused", async (t) => {
  subtitleRoutes(t, { [`${SUBS}/subtitles/movie/tt0032599.json`]: SUBS_ANSWER });
  storing(t);
  const config = { addons: [`${SUBS}/manifest.json`], subtitles: true };
  const [first] = await stremio.subtitles(subtitleQuery(), { config });
  assert.throws(() => stremio.subtitle(first.id, { config: { ...config, addons: ["https://subs.example/key=OTHER"] } }), /search again/);
  assert.throws(() => stremio.subtitle(first.id, { config: { ...config, addons: [SUBS, STREAMS] } }), /search again/);
  assert.throws(() => stremio.subtitle("../" + first.id, { config }), /search again/);
});

test("Episodes are asked by IMDb episode id, only of addons whose resources, types and prefixes serve them", async (t) => {
  const kitsuOnly = "https://kitsu-subs.example";
  const moviesOnly = "https://movie-subs.example";
  const asked = subtitleRoutes(t, {
    [`${kitsuOnly}/manifest.json`]: { id: "k", resources: [{ name: "subtitles", types: ["series"], idPrefixes: ["kitsu:"] }], types: ["series"] },
    [`${moviesOnly}/manifest.json`]: { id: "m", resources: ["subtitles"], types: ["movie"], idPrefixes: ["tt"] },
    [`${STREAMS}/manifest.json`]: STREAM_MANIFEST,
    [`${SUBS}/subtitles/series/tt0903747:1:2.json`]: { subtitles: [{ url: "https://dl.subs.example/e.srt", lang: "ger" }] },
  });
  storing(t);
  const config = { addons: [kitsuOnly, moviesOnly, STREAMS, SUBS], subtitles: true };
  const found = await stremio.subtitles({ type: "episode", imdb: "tt0903747", season: 1, episode: 2, languages: ["de"] }, { config });
  assert.deepEqual(found.map((c) => c.lang), ["de"]);
  assert.deepEqual(asked.filter((url) => url.includes("/subtitles/")), [`${SUBS}/subtitles/series/${encodeURIComponent("tt0903747:1:2")}.json`]);
});

test("Release details require opt-in and saved subtitle links expire", async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const asked = serving(t, {
    [`${SUBS}/manifest.json`]: { ...SUBS_MANIFEST, resources: [{ name: "subtitles", extraSupported: ["filename", "videoHash", "videoSize"] }] },
    [`${SUBS}/subtitles/movie/tt0032599.json`]: SUBS_ANSWER,
  });
  storing(t);
  const config = { addons: [SUBS], subtitles: true };
  const found = await stremio.subtitles(subtitleQuery({ hash: "8e245d9679d31e12", size: 734003200, filename: "Private.Name.mkv" }), { config });
  assert.deepEqual(asked.filter((url) => url.includes("/subtitles/")), [`${SUBS}/subtitles/movie/tt0032599.json`]);
  assert.ok(stremio.subtitle(found[0].id, { config }).url);
  now += 3 * 24 * 3600 * 1000;
  assert.throws(() => stremio.subtitle(found[0].id, { config }), /search again/);
});

test("Declared extras are sent; a link to the person's own servers is never offered", async (t) => {
  const declared = { ...SUBS_MANIFEST, resources: [{ name: "subtitles", extraSupported: ["videoHash", "videoSize"] }] };
  const asked = serving(t, {
    [`${SUBS}/manifest.json`]: declared,
    [`${SUBS}/subtitles/movie/tt0032599/videoHash=8e245d9679d31e12&videoSize=734003200.json`]: { subtitles: [
      { url: "http://192.168.1.20:11470/subtitles.vtt?from=x", lang: "eng" },
      { url: "https://files.example/1.srt", lang: "eng" },
    ] },
  });
  storing(t);
  const config = { addons: [SUBS], subtitles: true, subtitle_extras: true, streaming_server: "http://192.168.1.20:11470" };
  const found = await stremio.subtitles(subtitleQuery({ hash: "8e245d9679d31e12", size: 734003200, filename: "Private.Name.mkv" }), { config });
  assert.equal(found.length, 1);
  assert.deepEqual(stremio.subtitle(found[0].id, { config }), { url: "https://files.example/1.srt" });
  assert.ok(asked.every((url) => !url.includes("Private")));
});

test("One failing subtitle addon leaves the others' answers; all failing is an error, not an empty list", async (t) => {
  const broken = "https://broken.example";
  subtitleRoutes(t, { [`${SUBS}/subtitles/movie/tt0032599.json`]: SUBS_ANSWER });
  storing(t);
  const some = await stremio.subtitles(subtitleQuery({ languages: ["en"] }), { config: { addons: [broken, SUBS], subtitles: true } });
  assert.equal(some.length, 2);
  await assert.rejects(stremio.subtitles(subtitleQuery(), { config: { addons: [broken], subtitles: true } }), /No subtitle addon answered/);
  // A title with neither IMDb nor TMDB id asks nobody.
  assert.deepEqual(await stremio.subtitles({ type: "movie", filename: "x.mkv", languages: [] }, { config: { addons: [broken], subtitles: true } }), []);
});

test("Subtitle addons past the time budget are not asked, and a search cut short with no answer fails", async (t) => {
  const slow = "https://slow.example";
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const asked = [];
  let slowManifests = false;
  const answer = (url, body) => ({ ok: true, status: 200, url, headers: {}, json: async () => body });
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    if (slowManifests) {
      now += 6000;
      return answer(url, SUBS_MANIFEST);
    }
    if (url === `${slow}/manifest.json`) return answer(url, { ...SUBS_MANIFEST, id: "slow" });
    if (url === `${SUBS}/manifest.json`) return answer(url, SUBS_MANIFEST);
    if (url.startsWith(`${slow}/subtitles/`)) {
      now += 6000;
      return answer(url, { subtitles: [{ url: "https://dl.slow.example/1.srt", lang: "en" }] });
    }
    if (url.startsWith(`${SUBS}/subtitles/`)) return answer(url, SUBS_ANSWER);
    throw new Error(`unexpected fetch ${url}`);
  });
  storing(t);
  const found = await stremio.subtitles(subtitleQuery(), { config: { addons: [slow, SUBS], subtitles: true } });
  assert.equal(found.length, 1);
  assert.ok(!asked.some((url) => url.startsWith(SUBS)));
  // A manifest read that uses up the time: nothing answered, so no empty list rex would keep.
  storage.set("manifests", {});
  asked.length = 0;
  slowManifests = true;
  await assert.rejects(stremio.subtitles(subtitleQuery(), { config: { addons: [SUBS], subtitles: true } }), /out of time/);
  assert.deepEqual(asked, [`${SUBS}/manifest.json`]);
});

test("A known subtitle addon is asked before an unread manifest", async (t) => {
  const unknown = "https://unknown.example";
  const asked = subtitleRoutes(t, { [`${unknown}/manifest.json`]: { id: "u", resources: ["catalog"], types: ["movie"] },
    [`${SUBS}/subtitles/movie/tt0032599.json`]: SUBS_ANSWER });
  storing(t).set("manifests", { [SUBS]: SUBS_MANIFEST });
  await stremio.subtitles(subtitleQuery(), { config: { addons: [unknown, SUBS], subtitles: true } });
  assert.deepEqual(asked, [`${SUBS}/subtitles/movie/tt0032599.json`, `${unknown}/manifest.json`]);
});

test("A title with only a TMDB id asks addons that take tmdb: ids", async (t) => {
  const tmdb = "https://tmdb-subs.example";
  const asked = serving(t, {
    [`${tmdb}/manifest.json`]: { id: "t", resources: ["subtitles"], types: ["series"], idPrefixes: ["tmdb:"] },
    [`${SUBS}/manifest.json`]: SUBS_MANIFEST,
    [`${tmdb}/subtitles/series/tmdb:1396:1:2.json`]: { subtitles: [{ url: "https://dl.tmdb.example/1.srt", lang: "fre" }] },
  });
  storing(t);
  const found = await stremio.subtitles({ type: "episode", tmdb: 1396, season: 1, episode: 2, languages: [] }, { config: { addons: [SUBS, tmdb], subtitles: true } });
  assert.deepEqual(found.map((c) => c.lang), ["fr"]);
  assert.equal(asked.filter((url) => url.includes("/subtitles/")).length, 1);
});

test("A typed server address without a scheme is still private; a self-hosted addon may link to itself", async (t) => {
  const local = "http://192.168.1.20:7000";
  serving(t, {
    [`${SUBS}/manifest.json`]: SUBS_MANIFEST,
    [`${SUBS}/subtitles/movie/tt0032599.json`]: { subtitles: [
      { url: "https://192.168.1.30/a.srt", lang: "eng" },
      { url: "http://192.168.1.30:80/b.srt", lang: "eng" },
      { url: "http://192.168.1.20:7000/c.srt", lang: "eng" },
    ] },
    [`${local}/manifest.json`]: { ...SUBS_MANIFEST, id: "local" },
    [`${local}/subtitles/movie/tt0032599.json`]: { subtitles: [{ url: "http://192.168.1.20:7000/own.srt", lang: "eng" }] },
  });
  storing(t);
  const config = { addons: [SUBS, local], subtitles: true, subtitle_extras: true, streaming_server: "192.168.1.30", local_server: "192.168.1.20:7000" };
  const found = await stremio.subtitles(subtitleQuery(), { config });
  assert.deepEqual(found.map((c) => stremio.subtitle(c.id, { config }).url), ["http://192.168.1.20:7000/own.srt"]);
});

test("Turning subtitles on leaves playback as it was", async (t) => {
  const saved = storing(t);
  saved.set("info", { film: { kind: "movie", sid: "tt0063350" } });
  saved.set("manifests", { [STREAMS]: STREAM_MANIFEST, [SUBS]: SUBS_MANIFEST });
  serving(t, {});
  assert.deepEqual(await stremio.open("film", { config: { addons: [STREAMS, SUBS], subtitles: true } }), { url: "https://files.example/tt0063350.mkv" });
});

// AIOStreams 2.39.2 and AIOMetadata 4.3.2 as they answered on 2026-12-23. AIOStreams only finds
// streams and AIOMetadata only lists titles: each needs the other, and neither link alone plays.
const AIOSTREAMS = "https://aiostreams.example/stremio/user/config";
const AIOMETADATA = "https://aiometadata.example/stremio/user";

async function aioRoutes() {
  return {
    [`${AIOSTREAMS}/manifest.json`]: await fixture("aiostreams-manifest.json"),
    [`${AIOMETADATA}/manifest.json`]: await fixture("aiometadata-manifest.json"),
    [`${AIOMETADATA}/catalog/movie/tmdb.top_rated.json`]: await fixture("aiometadata-movie-top-rated.json"),
  };
}

test("A stream addon alone says a catalog addon is missing, rather than syncing nothing", async (t) => {
  serving(t, await aioRoutes());
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: [`${AIOSTREAMS}/manifest.json`] } }), /lists films or shows.*AIOStreams.*catalog addon/s);
});

test("A catalog addon alone says a stream addon is missing, rather than holding every title", async (t) => {
  serving(t, await aioRoutes());
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: [`${AIOMETADATA}/manifest.json`] } }), /gives streams.*stream addon/s);
});

test("Catalog and stream links together sync, and a configure page's link is read as its manifest", async (t) => {
  serving(t, await aioRoutes());
  storing(t);
  const items = await stremio.items({ config: { addons: [`${AIOMETADATA}/configure`, `${AIOSTREAMS}/manifest.json`] } });
  assert.equal(items.length, 12);
});

// Changed deliberately (2027-01-02): with subtitles on, a subtitle addon beside a catalog addon
// synced 12 titles that nothing streams, and beside a stream addon synced nothing, with no word.
test("Subtitle addons alone need nothing else; beside catalogs or streams the missing side is named", async (t) => {
  const SUBS = "https://subs.example";
  serving(t, { ...await aioRoutes(), [`${SUBS}/manifest.json`]: (await fixture("opensubtitles-v3-tt0032599.json")).manifest });
  storing(t);
  const sync = (...addons) => stremio.items({ config: { addons: [SUBS, ...addons].map((root) => `${root}/manifest.json`), subtitles: true } });
  assert.deepEqual(await sync(), []);
  await assert.rejects(sync(AIOMETADATA), /gives streams.*stream addon/s);
  await assert.rejects(sync(AIOSTREAMS), /lists films or shows.*catalog addon/s);
  assert.equal((await sync(AIOMETADATA, AIOSTREAMS)).length, 12);
});

test("A link that was never configured is named", async (t) => {
  serving(t, { ...await aioRoutes(), "https://aiostreams.example/stremio/manifest.json": await fixture("aiostreams-unconfigured-manifest.json") });
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: [`${AIOMETADATA}/manifest.json`, "https://aiostreams.example/stremio/manifest.json"] } }),
    /AIOStreams.*not set up/s);
});

test("Catalogs to take that match nothing are named with the ones there are", async (t) => {
  serving(t, await aioRoutes());
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: [`${AIOMETADATA}/manifest.json`, `${AIOSTREAMS}/manifest.json`], catalogs: ["movie/top"] } }),
    /movie\/top.*movie\/tmdb\.top_rated/s);
});

test("A private address without its permission says which setting gives it", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("fetch: 192.168.1.20 is not in the addon's hosts"); });
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: ["http://192.168.1.20:3000/manifest.json"] } }), /192\.168\.1\.20.*Local Stremio server address/s);
});

/** A clock `sleep` moves, and AIOStreams' own limiter on it: 10 stream requests per 15 s, then its
 * recorded refusal, which is HTTP 200 with an error for a stream. `status` 429 is what others send. */
async function limited(t, { status, stuck } = {}) {
  const refusal = await fixture("aiostreams-rate-limited.json");
  const routes = await aioRoutes();
  const [max, window] = refusal.headers["ratelimit-policy"].split(";w=").map(Number);
  let now = 1_800_000_000_000;
  let opened = now;
  let hits = 0;
  const slept = [];
  t.mock.method(Date, "now", () => now);
  const previous = globalThis.sleep;
  globalThis.sleep = async (ms) => { slept.push(ms); now += ms; };
  t.after(() => { globalThis.sleep = previous; });
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = decodeURIComponent(url);
    if (Object.hasOwn(routes, path)) return { ok: true, status: 200, url, headers: {}, json: async () => routes[path] };
    if (path.startsWith(`${AIOSTREAMS}/stream/`)) {
      if (now - opened >= window * 1000) [opened, hits] = [now, 0];
      hits += 1;
      if (stuck || hits > max) {
        const code = status ?? refusal.status;
        const headers = { ...refusal.headers, "retry-after": String(Math.ceil((opened + window * 1000 - now) / 1000) || 1) };
        return { ok: code === 200, status: code, url, headers, json: async () => refusal.body };
      }
      const id = path.slice(path.lastIndexOf("/") + 1, -".json".length);
      return { ok: true, status: 200, url, headers: {}, json: async () => ({ streams: [{ url: `https://files.example/${id}.mkv`, name: "1080p" }] }) };
    }
    if (url.startsWith("https://files.example/")) return { ok: true, status: 206, url, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/4194304" } };
    throw new Error(`unexpected fetch ${url}`);
  });
  storing(t);
  const ctx = { config: { addons: [`${AIOMETADATA}/manifest.json`, `${AIOSTREAMS}/manifest.json`] } };
  return { ctx, items: await stremio.items(ctx), slept };
}

for (const status of [200, 429]) {
  test(`A stream addon's rate limit (HTTP ${status}) is waited out, so every title opens`, async (t) => {
    const { ctx, items, slept } = await limited(t, { status });
    assert.equal(items.length, 12);
    for (const { id } of items) assert.match((await stremio.open(id, ctx)).url, /^https:\/\/files\.example\/tt\d+\.mkv$/);
    assert.ok(slept.length > 0);
  });
}

test("A rate limit that never lifts ends within the call's time and is what the title's error says", async (t) => {
  const { ctx, items, slept } = await limited(t, { stuck: true });
  await assert.rejects(stremio.open(items[0].id, ctx), /aiostreams\.example.*limit/i);
  assert.ok(slept.reduce((sum, ms) => sum + ms, 0) <= 60_000);
});

test("An unused or mistyped link beside a working setup doesn't stop its sync", async (t) => {
  serving(t, { ...await aioRoutes(), "https://aiostreams.example/stremio/manifest.json": await fixture("aiostreams-unconfigured-manifest.json") });
  storing(t);
  const addons = [`${AIOMETADATA}/manifest.json`, `${AIOSTREAMS}/manifest.json`, "https://aiostreams.example/stremio/manifest.json"];
  assert.equal((await stremio.items({ config: { addons } })).length, 12);
});

test("A notice among an addon's streams doesn't hide an archive the person's own server can open", async (t) => {
  const saved = storing(t);
  saved.set("info", { film: { kind: "movie", sid: "tt0063350" } });
  saved.set("manifests", { [AIOSTREAMS]: await fixture("aiostreams-manifest.json") });
  const [notice] = (await fixture("aiostreams-rate-limited.json")).body.streams;
  const created = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.startsWith(AIOSTREAMS)) return { ok: true, status: 200, url, headers: {}, json: async () => ({ streams: [notice, { zipUrls: [["https://trusted.example/film.zip", 3000000]] }] }) };
    if (url === "http://engine.example/zip/create") { created.push(url); return { ok: true, status: 200, url, headers: {}, json: async () => ({ key: "k1" }) }; }
    return { ok: true, status: 206, url, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/4194304" } };
  });
  const config = { addons: [AIOSTREAMS], archive_server: "http://engine.example", archive_origins: ["https://trusted.example"] };
  assert.equal((await stremio.open("film", { config })).url, "http://engine.example/zip/stream?key=k1");
  assert.equal(created.length, 1);
});

test("A limited addon is asked again only after the whole wait it names", async (t) => {
  const saved = storing(t);
  saved.set("info", { film: { kind: "movie", sid: "tt0063350" } });
  saved.set("manifests", { [AIOSTREAMS]: await fixture("aiostreams-manifest.json") });
  const slept = [];
  const previous = globalThis.sleep;
  globalThis.sleep = async (ms) => { slept.push(ms); };
  t.after(() => { globalThis.sleep = previous; });
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!url.startsWith(AIOSTREAMS)) return { ok: true, status: 206, url, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/4194304" } };
    if (slept.reduce((sum, ms) => sum + ms, 0) < 40_000) return { ok: false, status: 429, url, headers: { "retry-after": "40" } };
    return { ok: true, status: 200, url, headers: {}, json: async () => ({ streams: [{ url: "https://files.example/film.mkv" }] }) };
  });
  assert.equal((await stremio.open("film", { config: { addons: [AIOSTREAMS] } })).url, "https://files.example/film.mkv");
  assert.equal(slept.length, 1);
});

test("Links that can't play what they list are named: subtitles on without a subtitle addon, streams for another type", async (t) => {
  const SHOWS = "https://shows.example";
  serving(t, { ...await aioRoutes(), [`${SHOWS}/manifest.json`]: { id: "shows", name: "Shows only", resources: [{ name: "stream", types: ["series"] }], catalogs: [] } });
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: [AIOMETADATA], subtitles: true } }), /gives streams/);
  await assert.rejects(stremio.items({ config: { addons: [AIOMETADATA, SHOWS] } }), /gives streams.*Shows only/s);
});

// A person's own AIOMetadata 4.x setup, captured 2027-01-01: catalogs with their own type names
// (Films, TV), one hidden from home, an empty Trakt watchlist and the "Rate Me" button.
const AIOM = "https://aiometadata.example/stremio/00000000-0000-4000-8000-000000000000";
async function personal(change = (data) => data) {
  const data = change(await fixture("aiometadata-personal.json"));
  return { [`${AIOM}/manifest.json`]: data.manifest, [`${STREAMS}/manifest.json`]: STREAM_MANIFEST,
    ...Object.fromEntries(Object.entries(data.answers).map(([path, answer]) => [AIOM + path, answer])) };
}
const only = (...ids) => (data) => ({ ...data, manifest: { ...data.manifest, catalogs: data.manifest.catalogs.filter(({ id }) => ids.includes(id)) } });
const both = (config = {}) => ({ config: { addons: [`${AIOM}/manifest.json`, `${STREAMS}/manifest.json`], ...config } });

test("AIOMetadata catalogs with their own type names list films and episodes that play", async (t) => {
  const routes = await personal(only("tmdb.top_movie", "tmdb.top_series"));
  serving(t, routes);
  storing(t);
  const items = await stremio.items(both());
  const films = routes[`${AIOM}/catalog/Films/tmdb.top_movie.json`].metas;
  assert.deepEqual(items.filter(({ kind }) => kind === "movie").map(({ ids }) => ids.imdb), films.map(({ id }) => id));
  const episodes = items.filter(({ kind }) => kind === "episode");
  assert.equal(episodes.length, 3);
  assert.match((await stremio.open(episodes[0].id, both())).url, /^https:\/\/files\.example\/tt\d+:\d+:\d+\.mkv$/);
  assert.match((await stremio.open(items[0].id, both())).url, /^https:\/\/files\.example\/tt\d+\.mkv$/);
});

test("A catalog renamed tv in AIOMetadata is told from a list of channels by its id", async (t) => {
  const routes = await personal(only("tmdb.top_series"));
  const [catalog] = routes[`${AIOM}/manifest.json`].catalogs;
  catalog.type = "tv";
  routes[`${AIOM}/catalog/tv/tmdb.top_series.json`] = routes[`${AIOM}/catalog/TV/tmdb.top_series.json`];
  serving(t, routes);
  storing(t);
  assert.equal((await stremio.items(both())).length, 3);
});

test("A catalog hidden from home is asked for with the genre None it offers, unless a filter names one", async (t) => {
  const routes = await personal(only("tmdb.top_rated"));
  routes[`${AIOM}/catalog/movie/tmdb.top_rated/genre=Drama.json`] = { metas: routes[`${AIOM}/catalog/movie/tmdb.top_rated/genre=None.json`].metas.slice(0, 1) };
  const asked = serving(t, routes);
  storing(t);
  assert.equal((await stremio.items(both())).length, 4);
  assert.ok(asked.includes(`${AIOM}/catalog/movie/tmdb.top_rated/genre=None.json`));
  assert.equal((await stremio.items(both({ filters: ["movie/tmdb.top_rated genre=Drama"] }))).length, 1);
});

test("A required genre without None still needs a filter", async (t) => {
  serving(t, await personal((data) => {
    const kept = only("tmdb.top_rated")(data);
    kept.manifest.catalogs[0].extra[0].options = ["Action", "Drama"];
    return kept;
  }));
  storing(t);
  await assert.rejects(stremio.items(both()), /None of your links lists films or shows/);
});

test("An empty watchlist is left out and the other catalogs stay; every list empty fails the sync", async (t) => {
  const routes = await personal(only("tmdb.top_movie", "trakt.watchlist.movies"));
  serving(t, routes);
  storing(t);
  assert.equal((await stremio.items(both())).length, 4);
  routes[`${AIOM}/catalog/Films/tmdb.top_movie.json`] = { metas: [] };
  await assert.rejects(stremio.items(both()), /Catalog returned no titles: Films\/tmdb\.top_movie, movie\/trakt\.watchlist\.movies/);
});

test("AIOMetadata's Rate Me page is no stream: alone it fails the sync, beside a stream addon it does no harm", async (t) => {
  const routes = await personal(only("tmdb.top_movie"));
  const page = Object.entries(routes).find(([path]) => path.startsWith(`${AIOM}/stream/movie/`))[1];
  for (const { id } of routes[`${AIOM}/catalog/Films/tmdb.top_movie.json`].metas) routes[`${AIOM}/stream/movie/${id}.json`] = page;
  serving(t, routes);
  storing(t);
  await assert.rejects(stremio.items({ config: { addons: [`${AIOM}/manifest.json`] } }), /links to web pages.*Add a stream addon's link too/);
  const items = await stremio.items(both());
  assert.equal(items.length, 4);
  assert.match((await stremio.open(items[0].id, both())).url, /^https:\/\/files\.example\//);
  // An addon that lists titles and really streams them, as AIOStreams around a catalog addon does.
  for (const path of Object.keys(routes)) if (path.startsWith(`${AIOM}/stream/`)) routes[path] = { streams: [...page.streams, { url: "https://files.example/a.mkv" }] };
  assert.equal((await stremio.items({ config: { addons: [`${AIOM}/manifest.json`] } })).length, 4);
});

// The shape of AIOMetadata's noticeMeta and AIOStreams' createErrorMeta, from their sources: no
// failing list could be captured.
test("An addon's error shown as a title never becomes a film", async (t) => {
  const routes = await personal(only("tmdb.top_movie"));
  const path = `${AIOM}/catalog/Films/tmdb.top_movie.json`;
  const films = routes[path].metas;
  serving(t, routes);
  storing(t);
  for (const prefix of ["aiom.error.", "aiostreamserror."]) {
    const notice = { id: `${prefix}%7B%7D`, type: "movie", name: "⚠️ Trakt", description: "Token expired https://x.example/secret" };
    routes[path] = { metas: [notice, ...films] };
    assert.equal((await stremio.items(both())).length, films.length);
    routes[path] = { metas: [notice] };
    await assert.rejects(stremio.items(both()), (error) => /Token expired/.test(error.message) && !/secret/.test(error.message));
  }
});

test("Catalogs of channels, people and collections are never asked for; mixed ones give their films", async (t) => {
  const routes = await personal(only("tmdb.top_movie"));
  const types = ["tv", "collection", "person"];
  routes[`${AIOM}/manifest.json`].catalogs.push(...types.map((type) => ({ type, id: "x" })), { type: "My List", id: "mixed" });
  const [film] = routes[`${AIOM}/catalog/Films/tmdb.top_movie.json`].metas;
  routes[`${AIOM}/catalog/My List/mixed.json`] = { metas: [film, { id: "x:1", type: "tv", name: "A channel" }, { id: "x:2", name: "No type" }] };
  const asked = serving(t, routes);
  storing(t);
  assert.equal((await stremio.items(both())).length, 5);
  assert.ok(asked.includes(`${AIOM}/catalog/My%20List/mixed.json`));
  assert.ok(!asked.some((url) => types.some((type) => url.includes(`/catalog/${type}/`))));
});

test("Titles of a list that came back empty still play, and keep the stream they were pinned to", async (t) => {
  const routes = await personal(only("tmdb.top_movie", "tmdb.top_rated"));
  serving(t, routes);
  const saved = storing(t);
  const film = (await stremio.items(both())).find(({ id }) => id.includes("films-tmdb-top-movie"));
  await stremio.open(film.id, both());
  routes[`${AIOM}/catalog/Films/tmdb.top_movie.json`] = { metas: [] };
  assert.ok(!(await stremio.items(both())).some(({ id }) => id === film.id));
  assert.ok(saved.has(`pin:${film.id}`));
  assert.match((await stremio.open(film.id, both())).url, /^https:\/\/files\.example\//);
});

test("An addon that gives web pages for some titles and video for others keeps syncing", async (t) => {
  const routes = await personal(only("tmdb.top_movie"));
  const page = Object.entries(routes).find(([path]) => path.startsWith(`${AIOM}/stream/movie/`))[1];
  const films = routes[`${AIOM}/catalog/Films/tmdb.top_movie.json`].metas;
  films.forEach(({ id }, at) => { routes[`${AIOM}/stream/movie/${id}.json`] = at !== 1 ? page : { streams: [{ url: "https://files.example/a.mkv" }] }; });
  serving(t, routes);
  const saved = storing(t);
  const alone = { config: { addons: [`${AIOM}/manifest.json`] } };
  assert.equal((await stremio.items(alone)).length, 4);
  // Every title sampled a page, but one played before.
  saved.set("pin:st-aio-metadata-films-tmdb-top-movie-" + films[0].id, "a.mkv");
  routes[`${AIOM}/stream/movie/${films[1].id}.json`] = page;
  assert.equal((await stremio.items(alone)).length, 4);
});

test("Films under a custom type name with a stream addon for shows only say what is missing", async (t) => {
  const routes = await personal(only("tmdb.top_movie"));
  routes[`${AIOM}/manifest.json`].resources = ["catalog", "meta"];
  routes[`${STREAMS}/manifest.json`] = { ...STREAM_MANIFEST, types: ["series"] };
  serving(t, routes);
  storing(t);
  await assert.rejects(stremio.items(both()), /None of your links gives streams for what they list/);
});

test("Six subtitle addons failing is told from running out of time, and a seventh is not asked", async (t) => {
  const roots = Array.from({ length: 7 }, (_, at) => `https://subs${at}.example`);
  const asked = serving(t, {});
  storing(t);
  storage.set("manifests", Object.fromEntries(roots.map((root) => [root, SUBS_MANIFEST])));
  await assert.rejects(stremio.subtitles(subtitleQuery(), { config: { addons: roots, subtitles: true } }), { message: "No subtitle addon answered" });
  assert.equal(asked.length, 6);
});

test("The stream check's help names as many probes as it makes", async (t) => {
  const { config: settings } = JSON.parse(await readFile(new URL("../addons/stremio/manifest.json", import.meta.url), "utf8"));
  const { help } = settings.find(({ key }) => key === "measure_streams");
  const saved = storing(t);
  saved.set("info", { film: { kind: "movie", sid: "tt1" } });
  saved.set("manifests", { [STREAMS]: STREAM_MANIFEST });
  serving(t, { [`${STREAMS}/stream/movie/tt1.json`]: { streams: Array.from({ length: 12 }, (_, at) => ({ url: `https://files.example/${at}.mkv` })) } });
  const words = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  const probes = async (height) => {
    let made = 0;
    globalThis.ffprobe = async () => { made += 1; return { streams: [{ codec_type: "video", height }] }; };
    await stremio.open("film", { config: { addons: [STREAMS], measure_streams: true, max_resolution: 720 } }).catch(() => {});
    return words[made];
  };
  assert.match(help, new RegExp(`up to ${await probes(1080)} candidate streams to find ${await probes(720)} that fit`));
});

test("Titles rex kept when it refused a sync that drops most of them still play; once rex agrees they are forgotten", async (t) => {
  const routes = await personal(only("tmdb.top_movie"));
  const path = `${AIOM}/catalog/Films/tmdb.top_movie.json`;
  const films = routes[path].metas;
  serving(t, routes);
  const saved = storing(t);
  const sync = (last_sync) => stremio.items({ ...both(), last_sync });
  routes[path] = { metas: films.slice(0, -1) };
  const old = (await sync(null)).at(-1);
  await stremio.open(old.id, both());
  routes[path] = { metas: films.slice(0, 1) };
  // Refused twice: last_sync stays where the first sync put it.
  for (let at = 0; at < 2; at += 1) assert.equal((await sync(100)).length, 1);
  assert.ok(saved.has(`pin:${old.id}`));
  assert.match((await stremio.open(old.id, both())).url, /^https:\/\/files\.example\//);
  // A refused list names another film: rex adds it, so it plays after the next refusal too.
  routes[path] = { metas: films.slice(-1) };
  const [added] = await sync(100);
  routes[path] = { metas: films.slice(0, 1) };
  for (let at = 0; at < 2; at += 1) await sync(100);
  assert.match((await stremio.open(added.id, both())).url, /^https:\/\/files\.example\//);
  await sync(200);
  assert.deepEqual(Object.keys(saved.get("info")).length, 1);
  assert.ok(!saved.has(`pin:${old.id}`));
});
