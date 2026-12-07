import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: finder } = await import(process.env.REX_TEST_SUBTITLE_FINDER_SOURCE || "../addons/subtitle-finder/main.js");
const fixture = async (name) => readFile(new URL(`./fixtures/subtitle-finder/${name}`, import.meta.url), "utf8");

test("refused keys name the provider each came from", async (t) => {
  // SubDL's and SubSource's answers to a key they don't know (recorded 2026-12-06 and 2026-12-07).
  const subdl = await fixture("subdl-refused-key.json");
  const subsource = await fixture("subsource-refused-key.json");
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = new URL(url).hostname;
    const [status, body] = host === "api.subdl.com" ? [403, subdl] : [401, subsource];
    return { ok: false, status, json: async () => JSON.parse(body) };
  });
  const config = { subdl_key: "rexTestBogusKey123", subsource_key: "rexTestBogusSS456" };
  await assert.rejects(() => finder.subtitles({ type: "movie", imdb: "tt0032599", languages: ["en"] }, { config }), {
    message: "SubDL refused the API key (HTTP 403): check the SubDL API key; SubSource refused the API key (HTTP 401): check the SubSource API key",
  });
});

test("a sync without any provider key says to set one", async () => {
  assert.throws(() => finder.items({ config: {} }), { message: "Set a SubDL or SubSource API key first" });
  assert.deepEqual(finder.items({ config: { subsource_key: "set" } }), []);
});
