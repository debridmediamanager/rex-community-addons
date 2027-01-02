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

test("a provider that fails beside one that answers is named in the log", async (t) => {
  // SubDL's recorded refusal, and a SubSource answer in the shape its API documents.
  const subdl = JSON.parse(await fixture("subdl-refused-key.json"));
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    if (url.hostname === "api.subdl.com") return { ok: false, status: 403, json: async () => subdl };
    const data = url.pathname.endsWith("/search") ? [{ movieId: 7, type: "movie", imdbId: "tt0032599" }] : [{ subtitleId: 428, releaseInfo: ["His Girl Friday"] }];
    return { ok: true, status: 200, json: async () => ({ data }) };
  });
  const warn = t.mock.method(console, "warn", () => {});
  const config = { subdl_key: "rexTestBogusKey123", subsource_key: "rexTestSS456" };
  const found = await finder.subtitles({ type: "movie", imdb: "tt0032599", languages: ["en"] }, { config });
  assert.deepEqual(found.map((one) => one.id), ["subsource:428"]);
  const lines = warn.mock.calls.map(({ arguments: [line] }) => line);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^SubDL refused the API key \(HTTP 403\)/);
  assert.doesNotMatch(lines[0], /rexTest/);
});

test("three-letter codes, bibliographic and terminology, find every language the providers have", async (t) => {
  // ISO 639-2's codes (B, then T where they differ) and SubDL's own code for each language.
  const codes = { EN: "eng", ES: "spa", DE: "ger deu", FR: "fre fra", IT: "ita", PT: "por por-PT", BR: "pob por-BR pt-BR", JA: "jpn", KO: "kor",
    ZH: "chi zho", AR: "ara", FA: "per fas", NL: "dut nld", PL: "pol", SV: "swe", RU: "rus", UK: "ukr", TR: "tur", ID: "ind",
    VI: "vie", TH: "tha", HI: "hin", HE: "heb", CS: "cze ces", EL: "gre ell", RO: "rum ron", HU: "hun", DA: "dan", FI: "fin", NO: "nor nob" };
  let asked;
  t.mock.method(globalThis, "fetch", async (url) => {
    asked = new URL(url).searchParams.get("languages");
    return { ok: true, status: 200, json: async () => ({ subtitles: [] }) };
  });
  const missed = [];
  for (const [want, tags] of Object.entries(codes)) for (const tag of tags.split(" ")) {
    asked = undefined;
    await finder.subtitles({ type: "movie", imdb: "tt0032599", languages: [tag] }, { config: { subdl_key: "fixture" } });
    if (asked !== want) missed.push(tag);
  }
  assert.deepEqual(missed, []);
});

test("a provider answering 200 with something that is no answer is named in the error and the log", async (t) => {
  let body;
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    if (url.hostname === "api.subdl.com") return { ok: true, status: 200, json: async () => JSON.parse(body) };
    const data = url.pathname.endsWith("/search") ? [{ movieId: 7, type: "movie", imdbId: "tt0032599" }] : [{ subtitleId: 428 }];
    return { ok: true, status: 200, json: async () => ({ data }) };
  });
  const warn = t.mock.method(console, "warn", () => {});
  const search = (config) => finder.subtitles({ type: "episode", imdb: "tt0032599", season: 1, episode: 1, languages: ["en"] }, { config });
  // A web page, no object, and a list with an entry missing.
  for (body of ["<!DOCTYPE html><title>Maintenance</title>", "null", '{"subtitles":[null]}']) {
    await assert.rejects(() => search({ subdl_key: "a" }), /^Error: SubDL returned an invalid answer/);
    warn.mock.resetCalls();
    await search({ subdl_key: "a", subsource_key: "b" }).catch(() => {});
    assert.match(warn.mock.calls[0].arguments[0], /^SubDL returned an invalid answer.*the other provider's subtitles are shown$/);
  }
});
