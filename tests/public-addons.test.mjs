import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: nasa } = await import(process.env.REX_TEST_NASA_SOURCE || "../addons/nasa/main.js");
const { default: iptv } = await import(process.env.REX_TEST_IPTV_SOURCE || "../addons/iptv/main.js");
const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

test("NASA asset manifests can use HTTP URLs with spaces", async (t) => {
  const data = JSON.parse(await fixture("nasa-artemis-origins-assets.json"));
  t.mock.method(globalThis, "fetch", async (link) => {
    assert.equal(link, "https://images-api.nasa.gov/asset/Artemis%20Origins");
    return { ok: true, json: async () => data };
  });
  assert.equal((await nasa.open("Artemis Origins")).url,
    "https://images-assets.nasa.gov/video/Artemis%20Origins/Artemis%20Origins~large.mp4");
});

test("Owncast channel attributes and tags survive directory sync", async (t) => {
  const playlist = await fixture("owncast-directory-excerpt.m3u");
  const stream = playlist.trim().split("\n").at(-1);
  const title = playlist.match(/tvg-ID="([^"]+)"/)[1];
  const state = new Map();
  const master = await fixture("owncast-newscentral-master.m3u8");
  globalThis.storage = { get: (key) => state.get(key), set: (key, value) => state.set(key, value), delete: (key) => state.delete(key) };
  globalThis.ffprobe = async (input) => {
    assert.match(input.playlist, /^http:\/\/wf\.newscentral\.ng:9080\/hls\/0\/stream\.m3u8$/m);
    return { format: { format_name: "hls" } };
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === stream) return { ok: true, url, text: async () => master };
    assert.equal(url, "https://owncast.directory/api/iptv");
    return { ok: true, text: async () => playlist };
  });
  const result = await iptv.items({ config: { source: "owncast", count: 1, first_number: 500, group: "news central" } });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].display.title, title);
  assert.ok(result.items[0].display.thumb.startsWith("http"));
  assert.equal(result.items[0].channel.guide[0].title, title);
  assert.match((await iptv.open(result.items[0].id)).playlist, /^http:\/\/wf\.newscentral\.ng:9080\/hls\/0\/stream\.m3u8$/m);
});
