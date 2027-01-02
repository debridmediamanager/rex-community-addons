import assert from "node:assert/strict";
import test from "node:test";

const { default: sports } = await import(process.env.REX_TEST_SPORTS_HIGHLIGHTS_SOURCE || "../addons/sports-highlights/main.js");

// The Blender Open Movies playlist as rex-addons' fake YouTube answers it (tests/fixtures/youtube).
const PLAYLIST = { title: "Official Blender Open Movies", videos: [
  { id: "l5OZu-IrXpw", title: "SINGULARITY - Painterly Space Adventure" },
  { id: "u9lj-c29dxI", title: "WING IT! - Blender Open Movie" },
] };
const config = { playlists: ["League | https://www.youtube.com/playlist?list=PL6B3937A5D230E335"], count: 3 };

function rig(t, call) {
  const previous = { addons: globalThis.addons, storage: globalThis.storage };
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
  const calls = [];
  globalThis.addons = { call: async (...args) => { calls.push(args); return call(...args); } };
  t.after(() => Object.assign(globalThis, previous));
  return calls;
}

test("an older YouTube addon without playlistVideos() and playVideo() is named as what to update", async (t) => {
  // What rex-addons 0.11 throws when Sports Highlights calls YouTube 1.2.1 (measured 2026-12-07).
  rig(t, (id, name) => { throw new Error(`YouTube exports no ${name}()`); });
  await assert.rejects(() => sports.items({ config, last_sync: null }), /^Error: Update the YouTube addon to 1\.3\.0 or newer/);
  await assert.rejects(() => sports.open("l5OZu-IrXpw"), /^Error: Update the YouTube addon to 1\.3\.0 or newer/);
});

test("other refusals from the YouTube addon reach the person as they are", async (t) => {
  rig(t, () => { throw new Error("sign in to YouTube first"); });
  await assert.rejects(() => sports.open("l5OZu-IrXpw"), /^Error: sign in to YouTube first$/);
});

test("a highlight plays the best picture once probed so; one probed by rex-addons keeps its 360p file", async (t) => {
  const answer = (id, name, key, options) => (name === "playlistVideos" ? PLAYLIST :
    options?.quality === "best" ? { playlist: "#EXTM3U", playlists: {} } : { url: "https://example.googlevideo.com/v.mp4" });
  const calls = rig(t, answer);
  const probed = [];
  // ffprobe's answer for the fake YouTube's 720p presentation of l5OZu-IrXpw (rex-addons e2e).
  globalThis.ffprobe = async (input) => {
    probed.push(input);
    if (probed.length === 2) throw new Error("ffprobe: the stream could not be read");
    return { format: { format_name: "hls" }, streams: [{ codec_type: "video", height: 720 }, { codec_type: "audio" }] };
  };
  const items = await sports.items({ config });
  assert.deepEqual(items.map((item) => [item.id, item.media_info?.format.format_name]), [["l5OZu-IrXpw", "hls"], ["u9lj-c29dxI", undefined]]);
  calls.length = 0;
  for (const id of ["l5OZu-IrXpw", "u9lj-c29dxI"]) await sports.open(id);
  // The probed one plays what it was probed with; the other as rex-addons probed it through open().
  assert.deepEqual(calls, [["youtube", "playVideo", "l5OZu-IrXpw", { quality: "best" }], ["youtube", "playVideo", "u9lj-c29dxI"]]);
  // The next sync keeps the probe and tries the other again.
  probed.length = 0;
  const again = await sports.items({ config });
  assert.equal(probed.length, 1);
  assert.deepEqual(again.map((item) => item.media_info?.format.format_name), ["hls", "hls"]);
});

test("a YouTube sign-out in the middle of a sync fails it with the reason, so rex keeps the highlights", async (t) => {
  rig(t, (id, name) => { if (name === "playlistVideos") return PLAYLIST; throw new Error("sign in to YouTube first"); });
  await assert.rejects(() => sports.items({ config }), { message: "sign in to YouTube first" });
});
