import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: anime } = await import(process.env.REX_TEST_ANIME_DRAMA_SOURCE || "../addons/anime-drama/main.js");

test("Anime airing this week covers all seven days of AniList's schedule", async (t) => {
  // AniList's airing schedule for a week from 2026-12-07 in its three pages of 50, and AniZip's
  // mappings of those shows (404 for the ones it doesn't know), recorded together.
  const recorded = JSON.parse(await readFile(new URL("./fixtures/anime-drama/anilist-week-and-anizip.json", import.meta.url), "utf8"));
  const lookups = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://graphql.anilist.co") {
      const { page = 1 } = JSON.parse(options.body).variables;
      const answer = recorded.pages[page - 1];
      return { ok: true, status: 200, json: async () => answer };
    }
    const id = new URL(url).searchParams.get("anilist_id");
    lookups.push(id);
    const mapped = recorded.anizip[id];
    if (typeof mapped === "number") return { ok: false, status: mapped, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ mappings: { imdb_id: mapped.imdb_id, themoviedb_id: mapped.themoviedb_id, thetvdb_id: mapped.thetvdb_id } }) };
  });
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
  const shows = [...new Set(recorded.pages.flatMap((page) => page.data.Page.airingSchedules).filter((row) => !row.media.isAdult).map((row) => String(row.media.id)))];
  const mapped = shows.filter((id) => typeof recorded.anizip[id] === "object" && Object.keys(recorded.anizip[id]).length);
  // The last show AniZip maps that airs on the week's last day, past the 25 airings a sync took before.
  const late = recorded.pages.at(-1).data.Page.airingSchedules.map((row) => String(row.media.id)).filter((id) => mapped.includes(id)).at(-1);
  const config = { config: { airing: true, count: 25, dramas: [] } };
  // A sync maps at most 30 new shows; the next ones map the rest.
  let [list] = await anime.collections(config);
  assert.equal(list.title, "Anime airing this week");
  assert.equal(lookups.length, 30);
  while (lookups.length < shows.length) [list] = await anime.collections(config);
  assert.equal(lookups.length, shows.length);
  assert.equal(list.items.length, mapped.length);
  const lateIds = Object.fromEntries(Object.entries({ imdb: recorded.anizip[late].imdb_id, tmdb: recorded.anizip[late].themoviedb_id, tvdb: recorded.anizip[late].thetvdb_id }).filter(([, value]) => value != null));
  assert.ok(list.items.some((item) => JSON.stringify(item.ids) === JSON.stringify(lateIds)));
  // Every show is mapped now: the next sync looks nothing up.
  lookups.length = 0;
  await anime.collections(config);
  assert.deepEqual(lookups, []);
});

test("AniZip asking to wait keeps what is mapped and maps the rest at the next sync", async (t) => {
  const recorded = JSON.parse(await readFile(new URL("./fixtures/anime-drama/anilist-week-and-anizip.json", import.meta.url), "utf8"));
  let answered = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://graphql.anilist.co") {
      const answer = recorded.pages[JSON.parse(options.body).variables.page - 1];
      return { ok: true, status: 200, json: async () => answer };
    }
    // AniZip's rate limit, as the rig met it on 2026-12-07, after the fifth lookup.
    if (++answered > 5) return { ok: false, status: 429, json: async () => ({}) };
    const mapped = recorded.anizip[new URL(url).searchParams.get("anilist_id")];
    if (typeof mapped === "number") return { ok: false, status: mapped, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ mappings: { imdb_id: mapped.imdb_id, themoviedb_id: mapped.themoviedb_id, thetvdb_id: mapped.thetvdb_id } }) };
  });
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
  const [list] = await anime.collections({ config: { airing: true, count: 25, dramas: [] } });
  assert.ok(list.items.length > 0);
  assert.equal(Object.keys(saved.get("mappings")).length, 5);
});

/** The recorded week, its AniZip answers passed through `change`, and the storage it writes. */
async function week(t, change) {
  const recorded = JSON.parse(await readFile(new URL("./fixtures/anime-drama/anilist-week-and-anizip.json", import.meta.url), "utf8"));
  const lookups = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://graphql.anilist.co") {
      const answer = recorded.pages[JSON.parse(options.body).variables.page - 1];
      return { ok: true, status: 200, json: async () => answer };
    }
    lookups.push(new URL(url).searchParams.get("anilist_id"));
    const mapped = change(lookups.length, recorded.anizip[lookups.at(-1)]);
    if (typeof mapped === "number") return { ok: false, status: mapped, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ mappings: mapped }) };
  });
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
  return { lookups, saved };
}

test("a show AniZip fails to answer for is asked about again, and the others are mapped", async (t) => {
  let failing = true;
  const { lookups, saved } = await week(t, (at, mapped) => {
    if (failing && at === 2) return 500;
    if (failing && at === 3) throw new Error("connection reset");
    return mapped;
  });
  const config = { config: { airing: true, count: 25, dramas: [] } };
  const [list] = await anime.collections(config);
  assert.ok(list.items.length > 0);
  const failed = lookups.slice(1, 3);
  assert.equal(Object.keys(saved.get("mappings")).length, 28);
  for (const id of failed) assert.ok(!Object.hasOwn(saved.get("mappings"), id));
  failing = false;
  lookups.length = 0;
  await anime.collections(config);
  for (const id of failed) assert.ok(lookups.includes(id), `${id} was not asked about again`);
});

test("with AniZip down and no show mapped the sync fails, so rex keeps its collection", async (t) => {
  await week(t, () => 503);
  await assert.rejects(() => anime.collections({ config: { airing: true, count: 25, dramas: [] } }), /AniZip answered HTTP 503/);
});

test("one language fills a drama collection of 50, read over TMDB's pages of 20", async (t) => {
  // Models TMDB's discover answer: 20 results a page with page and total_pages. Nothing is recorded.
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const query = new URL(url).searchParams;
    const page = Number(query.get("page") ?? 1);
    asked.push(`${query.get("with_original_language")} ${page}`);
    const pages = query.get("with_original_language") === "ko" ? 100 : 1;
    const first = query.get("with_original_language") === "ko" ? 1000 : 2000;
    const results = Array.from({ length: pages === 1 ? 7 : 20 }, (_, at) => ({ id: first + (page - 1) * 20 + at, popularity: 500 - (page - 1) * 20 - at }));
    return { ok: true, status: 200, json: async () => ({ page, results, total_pages: pages }) };
  });
  const config = { airing: false, count: 50, tmdb_token: "fixture", dramas: ["Korean drama | KO", "Thai drama | TH"] };
  const [korean, thai] = await anime.collections({ config });
  assert.deepEqual(korean.items.map((item) => item.ids.tmdb), Array.from({ length: 50 }, (_, at) => 1000 + at));
  assert.equal(thai.items.length, 7);
  assert.deepEqual(asked, ["ko 1", "ko 2", "ko 3", "th 1"]);
});
