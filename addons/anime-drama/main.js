const AIRING = `query ($from: Int, $until: Int, $count: Int) {
  Page(perPage: $count) {
    airingSchedules(airingAt_greater: $from, airingAt_lesser: $until, sort: TIME) {
      media { id isAdult }
    }
  }
}`;

async function airing(count) {
  const from = Math.floor(Date.now() / 1000);
  const response = await fetch("https://graphql.anilist.co", { method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Rex Anime and Asian Drama" },
    body: JSON.stringify({ query: AIRING, variables: { from, until: from + 7 * 86400, count } }),
  });
  if (!response.ok) throw new Error(`AniList answered HTTP ${response.status}`);
  const answer = await response.json();
  const schedules = answer.data?.Page?.airingSchedules;
  if (!Array.isArray(schedules)) throw new Error("AniList returned an invalid airing schedule");
  const shows = new Set(schedules.filter((row) => row.media?.id && !row.media.isAdult).map((row) => row.media.id));
  const items = [];
  for (const show of shows) {
    const response = await fetch(`https://api.ani.zip/mappings?anilist_id=${show}`);
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`AniZip answered HTTP ${response.status}`);
    const { mappings } = await response.json();
    const ids = {};
    if (/^tt\d+$/.test(mappings?.imdb_id ?? "")) ids.imdb = mappings.imdb_id;
    if (/^[1-9]\d*$/.test(mappings?.themoviedb_id ?? "")) ids.tmdb = mappings.themoviedb_id;
    if (/^[1-9]\d*$/.test(mappings?.thetvdb_id ?? "")) ids.tvdb = mappings.thetvdb_id;
    if (Object.keys(ids).length) items.push({ kind: "show", ids });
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
    const response = await fetch(`https://api.themoviedb.org/3/discover/tv?${query}`, { headers });
    if (!response.ok) throw new Error(`TMDB drama discovery answered HTTP ${response.status}`);
    const answer = await response.json();
    if (!Array.isArray(answer.results)) throw new Error("TMDB returned an invalid drama list");
    for (const item of answer.results) {
      if (!Number.isInteger(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      found.push(item);
    }
  }
  return found.sort((a, b) => b.popularity - a.popularity).slice(0, config.count)
    .map(({ id }) => ({ kind: "show", ids: { tmdb: id } }));
}

export default {
  async collections({ config }) {
    if (!Number.isInteger(config.count) || config.count < 1 || config.count > 50) throw new Error("Titles per collection must be between 1 and 50");
    const lists = [];
    if (config.airing) lists.push({ title: "Anime airing this week", items: await airing(config.count) });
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
