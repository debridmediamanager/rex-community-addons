import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: youtube } = await import(process.env.REX_TEST_YOUTUBE_SOURCE || "../addons/youtube/main.js");
const fixture = (name, encoding) => readFile(new URL(`./fixtures/youtube/${name}`, import.meta.url), encoding);

const HOUR = 3600 * 1000;
const PLAYLIST = "PL6B3937A5D230E335";
// A stand-in for the function cut out of YouTube's player script: it leaves links as they are.
const SCRIPT = "(function(){return function(){var m={};return {__proto__:{set:function(k,v){m[k]=v},get:function(k){return m[k]},go:function(){}}}}})";

/**
 * YouTube's player as rex-addons' tests answer it: a player answer in the recorded structure, and
 * the real headers and indexes of l5OZu-IrXpw's 1080p picture and AAC sound. `site.status(what, id)`
 * may refuse a request ("player", or a file's itag); `site.change(answer, id)` alters an answer.
 */
async function rig(t) {
  const [text, video, audio] = await Promise.all([fixture("tv-samsung-player-l5OZu-IrXpw.FABRICATED.json", "utf8"),
    fixture("l5OZu-IrXpw-137-header.bin"), fixture("l5OZu-IrXpw-140-header.bin")]);
  const template = Object.entries({ BASE: "https://r1.googlevideo.com", N: "n", VINIT_END: 740, VINDEX_START: 741, VINDEX_END: 1660, VLEN: 100218102,
    AINIT_END: 722, AINDEX_START: 723, AINDEX_END: 1234, ALEN: 6329139 }).reduce((all, [name, value]) => all.replaceAll(`{${name}}`, value), text);
  const site = { now: Date.parse("2027-01-02T00:00:00Z"), status: () => 200, change: () => {}, asked: [] };
  t.mock.method(Date, "now", () => site.now);
  t.mock.method(globalThis, "fetch", async (link, init) => {
    const url = new URL(link);
    if (url.pathname === "/youtubei/v1/player") {
      const id = JSON.parse(init.body).videoId;
      site.asked.push(id);
      const status = site.status("player", id);
      const answer = JSON.parse(template.replaceAll("o-FABRICATED", `o-${id}`));
      answer.videoDetails.videoId = id;
      site.change(answer, id);
      return { ok: status === 200, status, json: async () => answer };
    }
    assert.equal(url.pathname, "/videoplayback", link);
    const itag = url.searchParams.get("itag");
    const status = site.status(itag, url.searchParams.get("id").slice(2));
    return { ok: status === 200, status: status === 200 ? 206 : status, bytes: async () => new Uint8Array(itag === "140" ? audio : video) };
  });
  globalThis.sleep = async () => {};
  globalThis.ffprobe = async (input) => (typeof input === "string"
    ? { format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2" }, streams: [{ codec_type: "video", height: 268 }, { codec_type: "audio" }] }
    : { format: { format_name: "hls" }, streams: [{ codec_type: "audio" }, { codec_type: "video", height: 804 }] });
  const saved = new Map();
  site.saved = saved;
  globalThis.storage = { get: (key) => structuredClone(saved.get(key)), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key),
    keys: (prefix = "") => [...saved.keys()].filter((key) => key.startsWith(prefix)).sort() };
  saved.set("tokens", { access: "fixture", refresh: "fixture", expires_at: site.now + 1000 * 24 * HOUR });

  /** A sync with these videos in the one playlist followed, or with every source off; `last_sync`
   * as rex-addons 0.8 and newer give it. */
  site.sync = (ids, max_height = 1080, last_sync) => {
    const config = { count: 200, max_height, liked: false, watch_later: false, own: false, playlists: ids ? [PLAYLIST] : [] };
    saved.set("player", { id: "fixture", sts: 20761, code: SCRIPT, checked: site.now });
    if (ids) {
      saved.set("listing", { key: JSON.stringify([200, false, false, false, [PLAYLIST]]), at: site.now,
        lists: [{ title: "Films", videos: ids.map((id) => ({ id, title: id, channel: "Blender" })) }] });
    }
    return youtube.items({ config, last_sync });
  };
  return site;
}

const [A, B, C] = ["l5OZu-IrXpw", "u9lj-c29dxI", "_cMxraX_5RE"];
const episodes = (items) => items.map((item) => [item.id, item.episode]);

test("a sync that fails part way never leads to two episodes of one number", async (t) => {
  const site = await rig(t);
  site.status = (what, id) => (what === "player" && id === B ? 429 : 200);
  await assert.rejects(site.sync([A, B], 360), /429/);
  site.status = () => 200;
  assert.deepEqual(episodes(await site.sync([A, B], 360)), [[`yt-${A}`, 1], [`yt-${B}`, 2]]);
});

test("titles rex keeps when every source is turned off still play as they were checked", async (t) => {
  const site = await rig(t);
  const [item] = await site.sync([A]);
  assert.match(item.path, /\.m3u8$/);
  for (let sync = 0; sync < 2; sync += 1) assert.deepEqual(await site.sync(null, 1080, 100 + sync), []);
  const opened = await youtube.open(item.id);
  assert.ok(opened.playlist, "a title known as a 1080p pair plays its 360p file");
  // Turned on again, the numbers go on from where they were.
  assert.deepEqual(episodes(await site.sync([A, B], 1080, 102)), [[`yt-${A}`, 1], [`yt-${B}`, 2]]);
  // What leaves a playlist that still lists something is forgotten once rex took that list.
  await site.sync([B], 1080, 103);
  await site.sync([B], 1080, 104);
  assert.equal(site.saved.has(`v:${A}`), false);
});

test("a better picture that failed its check is checked again a day later; where there is none it is not", async (t) => {
  const site = await rig(t);
  // A's picture is refused for now. YouTube offers C only its 360p file.
  site.status = (what, id) => (what === "137" && id === A ? 403 : 200);
  site.change = (answer, id) => { if (id === C) answer.streamingData.adaptiveFormats = []; };
  const ends = (items) => items.map((item) => item.path.split(".").at(-1));
  assert.deepEqual(ends(await site.sync([A, C])), ["mp4", "mp4"]);
  site.status = () => 200;
  site.asked.length = 0;
  site.now += HOUR;
  await site.sync([A, C]);
  assert.deepEqual(site.asked, []);
  site.now += 24 * HOUR;
  const items = await site.sync([A, C]);
  assert.deepEqual(site.asked, [A]);
  assert.deepEqual(ends(items), ["m3u8", "mp4"]);
  assert.deepEqual(items.map((item) => item.episode), [1, 2]);
  site.now += 24 * HOUR;
  await site.sync([A, C]);
  assert.deepEqual(site.asked, [A]);
});

test("a picture that keeps failing is checked five more times, whichever way it fails", async (t) => {
  const site = await rig(t);
  // The picture is refused every day; on the third the player call fails too, on the fourth YouTube refuses the video.
  let day = 0;
  site.status = (what) => (what === "137" ? 403 : what === "player" && day === 2 ? 500 : 200);
  site.change = (answer) => { if (day === 3) answer.playabilityStatus = { status: "ERROR", reason: "Video unavailable" }; };
  for (; day < 12; day += 1, site.now += 25 * HOUR) {
    assert.equal((await site.sync([A])).length, 1, "it plays its 360p file all along");
  }
  assert.equal(site.asked.length, 6);
});

test("a 360p file an older version kept without saying why is checked once more, after new videos", async (t) => {
  const site = await rig(t);
  await site.sync([A], 360);
  const { retry, ...old } = site.saved.get(`v:${A}`);
  site.saved.set(`v:${A}`, { ...old, quality: 1080 });
  site.asked.length = 0;
  const items = await site.sync([A, B]);
  assert.deepEqual(site.asked, [B, A]);
  assert.match(items[0].path, /\.m3u8$/);
});

test("titles rex kept when it refused a sync that drops most of them play as they were checked; once rex agrees they are forgotten", async (t) => {
  const site = await rig(t);
  await site.sync([A, B, C], 1080, null);
  // Refused twice: last_sync stays where the first sync put it.
  for (let at = 0; at < 2; at += 1) assert.equal((await site.sync([C], 1080, 100)).length, 1);
  for (const id of [A, B]) assert.ok((await youtube.open(`yt-${id}`)).playlist, `${id} plays its 360p file`);
  await site.sync([C], 1080, 200);
  assert.deepEqual(storage.keys("v:"), [`v:${C}`]);
  assert.deepEqual(site.saved.get("known"), [C]);
});

test("titles of refused syncs, which rex added, stay until it takes a list", async (t) => {
  const site = await rig(t);
  const id = (n) => `n${String(n).padStart(10, "0")}`;
  const kept = () => storage.keys("v:").map((key) => key.slice(2)).sort();
  await site.sync([A, B, C], 360, null);
  // rex adds what each names before it refuses to remove the others.
  for (let n = 0; n < 3; n += 1) await site.sync([id(n)], 360, 100);
  assert.deepEqual(kept(), [A, B, C, id(0), id(1), id(2)].sort());
  // Installed again in between, which puts last_sync back to null: nothing is known, so all stay.
  for (let n = 3; n < 5; n += 1) await site.sync([id(n)], 360, null);
  assert.deepEqual(kept(), [A, B, C, ...[0, 1, 2, 3, 4].map(id)].sort());
  for (const name of kept()) assert.ok((await youtube.open(`yt-${name}`)).url, name);
  await site.sync([id(4)], 360, 200);
  assert.deepEqual(kept(), [id(4)]);
});

test("a video of a sync that stopped keeps its number to itself, also when its channel was not listed in between", async (t) => {
  for (const older of [false, true]) {
    const site = await rig(t);
    site.change = (answer, id) => { if (id === C) answer.videoDetails.channelId = "UCanother"; };
    site.status = (what, id) => (what === "player" && id === B ? 429 : 200);
    await assert.rejects(site.sync([A, B], 360, null), /429/);
    site.status = () => 200;
    await site.sync([C], 360, null);
    // What 1.3.1 and older left: A kept but noted nowhere, and its channel's count gone.
    if (older) {
      const first = site.saved.get("v:" + C);
      site.saved.set(`v:${A}`, { ...first, title: A, channel_id: "UCfirst", episode: 1 });
      site.saved.set("known", [C]);
      site.saved.set("numbers", { UCanother: 1 });
      site.saved.delete("sent");
      site.change = (answer, id) => { answer.videoDetails.channelId = id === C ? "UCanother" : "UCfirst"; };
    }
    const items = await site.sync([B, A, C], 360, 100);
    assert.deepEqual(items.map((item) => item.id), [B, A, C].map((id) => `yt-${id}`));
    assert.notEqual(items[0].episode, items[1].episode);
    t.mock.restoreAll();
  }
});

test("two videos an older version gave one number get one each, and keep them", async (t) => {
  const site = await rig(t);
  await site.sync([A, B], 360, null);
  site.saved.set(`v:${B}`, { ...site.saved.get(`v:${B}`), episode: 1 });
  site.saved.set("numbers", {});
  for (const last of [100, 200]) assert.deepEqual(episodes(await site.sync([A, B], 360, last)), [[`yt-${A}`, 1], [`yt-${B}`, 2]]);
  assert.equal((await site.sync([A, B, C], 360, 300))[2].episode, 3);
});

test("a malformed entry among YouTube's formats is passed over, also for the other addons", async (t) => {
  const site = await rig(t);
  site.change = (answer) => answer.streamingData.adaptiveFormats.unshift(null);
  const [item] = await site.sync([A]);
  assert.match(item?.path ?? "left out", /\.m3u8$/);
  assert.ok((await youtube.playVideo(A, { quality: "best" }, { config: { max_height: 1080 } })).playlist);
});

test("formats that are no list leave the video its 360p file", async (t) => {
  const site = await rig(t);
  site.change = (answer) => { answer.streamingData.adaptiveFormats = {}; };
  const [item] = await site.sync([A]);
  assert.match(item?.path ?? "left out", /\.mp4$/);
  // Checked again a day later, as any better picture that failed.
  site.change = () => {};
  site.now += 25 * HOUR;
  assert.match((await site.sync([A]))[0].path, /\.m3u8$/);
});
