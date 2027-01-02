import assert from "node:assert/strict";
import test from "node:test";

const { default: spotify } = await import(process.env.REX_TEST_SPOTIFY_SOURCE || "../addons/spotify/main.js");

// A liked song already looked up and matched, kept as the addon keeps it. Spotify's collection
// answer is modelled on the fields the addon reads: no answer from an account is published.
const SONG = "4u7EnebtmKWzUH433cf5Qv";
function rig(t) {
  const saved = new Map(Object.entries({
    tokens: { access: "fixture", refresh: "fixture", expires_at: Date.now() + 3600_000, user: "someone" },
    spclient: { hosts: ["spclient.example"], at: 0, checked: Date.now() },
    [`t:${SONG}`]: { title: "Bohemian Rhapsody", artists: ["Queen"], disc: 1, track: 11, duration_ms: 354320,
      album: { id: "1GbtB4zTqAsyfZEsm1RZfx", title: "A Night At The Opera", artist: "Queen", artist_gid: "aa", date: "1975-11-21" } },
    [`m:${SONG}`]: { video_id: "fJ9rUzIMcZQ", duration_ms: 354720, size: 5736965, bitrate: 129532, sample_rate: 44100, channels: 2 },
    "ar:aa": "",
  }));
  globalThis.storage = { get: (key) => structuredClone(saved.get(key)), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
  globalThis.sleep = async () => {};
  globalThis.addons = { call: async (id, name, video) => {
    assert.deepEqual([id, name], ["youtube", "songAudio"]);
    return { url: `https://r1.googlevideo.com/${video}` };
  } };
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "https://spclient.example/collection/v2/paging");
    return { ok: true, status: 200, headers: {}, json: async () => ({ items: [{ uri: `spotify:track:${SONG}`, added_at: 1 }] }) };
  });
  return saved;
}

test("songs rex keeps when every source is turned off still play", async (t) => {
  const saved = rig(t);
  const on = { config: { liked: true, playlists: false, albums: false } };
  const off = { config: { liked: false, playlists: false, albums: false } };
  const [song] = await spotify.items(on);
  assert.equal(song.id, `sp-${SONG}`);
  // rex changes nothing for an empty list, sync after sync.
  for (let sync = 0; sync < 2; sync += 1) assert.deepEqual(await spotify.items(off), []);
  assert.deepEqual(await spotify.open(song.id), { url: "https://r1.googlevideo.com/fJ9rUzIMcZQ" });
  assert.deepEqual((await spotify.items(on)).map((item) => item.id), [song.id]);
  // What leaves a library that still lists something is forgotten, also after such a sync.
  saved.set("known", [...saved.get("known"), "gone"]);
  saved.set("m:gone", { none: true });
  await spotify.items(on);
  assert.equal(saved.has("m:gone"), false);
});
