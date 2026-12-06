async function discover(config, kind, query) {
  const date = kind === "movie" ? "primary_release_date" : "first_air_date";
  const key = /^[a-f\d]{32}$/i.test(config.token) ? config.token : null;
  const headers = key ? {} : { Authorization: `Bearer ${config.token}` };
  const items = [];
  for (let page = 1; items.length < config.count; page += 1) {
    const params = new URLSearchParams({ ...query, page, include_adult: "false" });
    if (key) params.set("api_key", key);
    if (params.get("recent")) {
      params.set(`${date}.gte`, params.get("recent"));
      params.set(`${date}.lte`, new Date().toISOString().slice(0, 10));
      params.delete("recent");
    }
    const response = await fetch(`https://api.themoviedb.org/3/discover/${kind === "movie" ? "movie" : "tv"}?${params}`, { headers });
    if (!response.ok) throw new Error(`TMDB discovery answered HTTP ${response.status}`);
    const answer = await response.json();
    if (!Array.isArray(answer.results)) throw new Error("TMDB returned an invalid discovery page");
    items.push(...answer.results.filter((item) => Number.isInteger(item.id)).map((item) => ({ kind, ids: { tmdb: item.id } })));
    if (!answer.results.length || page >= answer.total_pages || page >= 10) break;
  }
  return items.slice(0, config.count);
}

export default {
  async collections({ config }) {
    if (!Number.isInteger(config.count) || config.count < 1 || config.count > 100) throw new Error("Titles per collection must be between 1 and 100");
    const recent = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const providers = [...new Set(config.providers.map((value) => value.trim()).filter(Boolean))];
    if (providers.some((id) => !/^\d+$/.test(id))) throw new Error("Streaming providers must be entered as TMDB provider IDs");
    const lists = [];
    for (const region of new Set(config.regions.map((value) => value.trim().toUpperCase()))) {
      if (!/^[A-Z]{2}$/.test(region)) throw new Error("Countries must be two-letter codes");
      const base = { watch_region: region, sort_by: "popularity.desc" };
      if (providers.length) base.with_watch_providers = providers.join("|");
      for (const [title, filters] of [["Popular", { with_watch_monetization_types: "flatrate|free|ads" }],
        ["Recent", { recent, with_watch_monetization_types: "flatrate|free|ads" }],
        ["Free to watch", { with_watch_monetization_types: "free|ads" }]]) {
        const query = { ...base, ...filters };
        lists.push({ title: `${title} in ${region}`, items: [...await discover(config, "movie", query), ...await discover(config, "show", query)] });
      }
    }
    return lists;
  },
};
