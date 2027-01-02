const AIRING = `query ($from: Int, $until: Int, $page: Int) {
  Page(page: $page, perPage: 50) {
    pageInfo { hasNextPage }
    airingSchedules(airingAt_greater: $from, airingAt_lesser: $until, sort: TIME) {
      media { id isAdult }
    }
  }
}`;
// A week of airings is a few pages; this bounds a schedule that never says it ended.
const AIRING_PAGES = 20;
// TMDB gives 20 dramas a page; more pages than this are never needed for 50 titles.
const DRAMA_PAGES = 5;
// AniZip lookups a sync makes for shows it hasn't mapped before; the rest wait for the next sync.
const NEW_MAPPINGS = 30;

/** Every show airing in the next seven days, each once, by its first airing: the whole week, so a
 * show in the library that airs on day six is in the collection too. Rex keeps those it has. */
async function airing() {
  const from = Math.floor(Date.now() / 1000);
  const shows = new Set();
  for (let page = 1; page <= AIRING_PAGES; page += 1) {
    const response = await fetch("https://graphql.anilist.co", { method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Rex Anime and Asian Drama" },
      body: JSON.stringify({ query: AIRING, variables: { from, until: from + 7 * 86400, page } }),
    });
    if (response.status === 429) throw new Error("AniList asked to wait (HTTP 429): the next sync tries again");
    if (!response.ok) throw new Error(`AniList answered HTTP ${response.status}`);
    const answer = await response.json();
    const schedules = answer.data?.Page?.airingSchedules;
    if (!Array.isArray(schedules)) throw new Error("AniList returned an invalid airing schedule");
    for (const row of schedules) if (row.media?.id && !row.media.isAdult) shows.add(row.media.id);
    if (!answer.data.Page.pageInfo?.hasNextPage || !schedules.length) break;
  }
  // A show's ids don't change: each is looked up once and kept, a show AniZip doesn't know as null.
  const known = storage.get("mappings") ?? {};
  const mappings = {};
  let looked = 0;
  let limited = false;
  const failures = [];
  const items = [];
  for (const show of shows) {
    let ids = known[show];
    if (ids === undefined) {
      if (limited || looked >= NEW_MAPPINGS) continue;
      looked += 1;
      let response;
      let found;
      try {
        response = await fetch(`https://api.ani.zip/mappings?anilist_id=${show}`);
        if (response.ok) ({ mappings: found } = await response.json());
      } catch (error) {
        failures.push(error.message);
        continue;
      }
      // AniZip asks to slow down: what is mapped stays, and the next sync maps more.
      if (response.status === 429) {
        limited = true;
        console.warn("AniZip asked to wait (HTTP 429): the next sync maps the remaining shows");
        continue;
      }
      if (response.status === 404) ids = null;
      else if (!response.ok) {
        // Not kept, so the next sync asks for this show again.
        failures.push(`AniZip answered HTTP ${response.status}`);
        continue;
      } else {
        ids = {};
        if (/^tt\d+$/.test(found?.imdb_id ?? "")) ids.imdb = found.imdb_id;
        if (/^[1-9]\d*$/.test(found?.themoviedb_id ?? "")) ids.tmdb = found.themoviedb_id;
        if (/^[1-9]\d*$/.test(found?.thetvdb_id ?? "")) ids.tvdb = found.thetvdb_id;
      }
    }
    mappings[show] = ids;
    if (ids && Object.keys(ids).length) items.push({ kind: "show", ids });
  }
  storage.set("mappings", mappings);
  if (failures.length) {
    // With no show to list the sync fails, so rex keeps the collection it has.
    if (!items.length) throw new Error(failures[0]);
    console.warn(`${failures.length} new show${failures.length === 1 ? "" : "s"} could not be matched, and the next sync tries again: ${failures[0]}`);
  }
  return items;
}

async function dramas(languages, config) {
  const found = [];
  const seen = new Set();
  const key = /^[a-f\d]{32}$/i.test(config.tmdb_token) ? config.tmdb_token : null;
  const headers = key ? {} : { Authorization: `Bearer ${config.tmdb_token}` };
  for (const language of new Set(languages)) {
    const query = new URLSearchParams({ with_original_language: language, with_genres: "18", sort_by: "popularity.desc", include_adult: "false" });
    if (key) query.set("api_key", key);
    // Each language may fill the whole collection, so each is read up to the configured count.
    let taken = 0;
    for (let page = 1; page <= DRAMA_PAGES && taken < config.count; page += 1) {
      query.set("page", page);
      const response = await fetch(`https://api.themoviedb.org/3/discover/tv?${query}`, { headers });
      if (!response.ok) throw new Error(`TMDB drama discovery answered HTTP ${response.status}`);
      const answer = await response.json();
      if (!Array.isArray(answer.results)) throw new Error("TMDB returned an invalid drama list");
      for (const item of answer.results) {
        if (!Number.isInteger(item.id) || seen.has(item.id)) continue;
        seen.add(item.id);
        found.push(item);
        taken += 1;
      }
      if (!answer.results.length || page >= (answer.total_pages ?? 1)) break;
    }
  }
  return found.sort((a, b) => b.popularity - a.popularity).slice(0, config.count)
    .map(({ id }) => ({ kind: "show", ids: { tmdb: id } }));
}

export default {
  async collections({ config }) {
    if (!Number.isInteger(config.count) || config.count < 1 || config.count > 50) throw new Error("Titles per collection must be between 1 and 50");
    const lists = [];
    if (config.airing) lists.push({ title: "Anime airing this week", items: await airing() });
    if (config.tmdb_token) for (const entry of config.dramas) {
      const [title, raw] = entry.split("|").map((part) => part.trim());
      const languages = raw?.toLowerCase().split(/[\s,]+/);
      if (!title || !languages?.length || languages.some((language) => !/^[a-z]{2}$/.test(language))) {
        throw new Error("Each drama collection needs its name and original-language codes, separated by |");
      }
      lists.push({ title, items: await dramas(languages, config) });
    }
    return lists;
  },
};
