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
  const routes = { [`${CINEMETA}/manifest.json`]: await fixture("cinemeta-manifest.json"), [`${CINEMETA}/catalog/series/top.json`]: cinemeta.catalog };
  for (const [id, meta] of Object.entries(cinemeta.meta)) routes[`${CINEMETA}/meta/series/${id}.json`] = meta;
  serving(t, routes);
  storing(t);
  // What 1.0.3 took: each series' regular episodes in catalog order, until the limit.
  const regular = (limit) => cinemeta.catalog.metas.flatMap(({ id }) => cinemeta.meta[id].meta.videos
    .filter((video) => video.season > 0 && Number(video.episode ?? video.number) > 0)
    .sort((a, b) => a.season - b.season || Number(a.episode ?? a.number) - Number(b.episode ?? b.number))
    .map((video) => `st-com-linvo-cinemeta-series-top-${id}-${video.season}-${video.episode ?? video.number}`)).slice(0, limit);
  const sync = async (limit) => (await stremio.items({ config: { addons: [`${CINEMETA}/manifest.json`], catalogs: ["series/top"], limit } })).map((item) => item.id);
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
    [`${root}/manifest.json`]: { id:"cinema",catalogs:[catalog],resources:["catalog"] },
    [`${root}/catalog/movie/search/search=Night of.json`]: page,
    [`${root}/catalog/movie/search/search=Night of&skip=1.json`]: page,
  });
  const items = await stremio.items({config:{addons:[root],filters:["movie/search search=Night of"],pages:5}});
  assert.equal(items.length,1);
  assert.equal(asked.length,3);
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
