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
