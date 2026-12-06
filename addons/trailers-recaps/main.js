async function videos(path, language, token) {
  const wanted = language.toLowerCase();
  const langs = [...new Set([wanted.split("-")[0], "en"])];
  const query = new URLSearchParams({ language, include_video_language: langs.join(",") });
  const key = /^[a-f\d]{32}$/i.test(token) ? token : null;
  if (key) query.set("api_key", key);
  const response = await fetch(`https://api.themoviedb.org/3/${path}/videos?${query}`, { headers: key ? {} : { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`TMDB videos answered HTTP ${response.status}`);
  const { results } = await response.json();
  if (!Array.isArray(results)) throw new Error("TMDB returned an invalid video list");
  return results.filter((video) => video.official && video.site === "YouTube" && langs.includes(video.iso_639_1) && /^[\w-]{11}$/.test(video.key ?? ""))
    .sort((a, b) => langs.indexOf(a.iso_639_1) - langs.indexOf(b.iso_639_1) || Number(b.size) - Number(a.size));
}

export default {
  async items({ config }) {
    const items = [];
    const seen = new Set();
    for (const entry of config.titles) {
      const target = /^(movie|show)\s+([1-9]\d*)(?:\s+season\s+(\d+))?$/i.exec(entry.trim());
      if (!target || target[1].toLowerCase() === "movie" && target[3]) throw new Error(`Use movie ID, show ID or show ID season NUMBER: ${entry}`);
      const kind = target[1].toLowerCase();
      const [, , id, season] = target;
      const list = await videos(`${kind === "movie" ? "movie" : "tv"}/${id}${season ? `/season/${season}` : ""}`, config.language, config.token);
      for (const [type, video] of [["trailer", list.find((video) => video.type === "Trailer")],
        ["featurette", season && list.find((video) => /\b(recap|previously|rückblick|résumé)\b/i.test(video.name))]]) {
        if (!video) continue;
        const key = `${kind}-${id}-${season ?? "title"}-${video.key}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const title = season ? `Season ${season} · ${video.name}` : video.name;
        items.push({ id: key, path: `trailers/${key}.mp4`, name: title, kind: "extra", extra_type: type,
          extra_for: { kind, ids: { tmdb: id } }, display: { title } });
      }
    }
    return items;
  },

  open(id) {
    const key = id.match(/^(?:movie|show)-\d+-(?:title|\d+)-([\w-]{11})$/)?.[1];
    if (!key) throw new Error("Unknown trailer or recap");
    return addons.call("youtube", "playVideo", key);
  },
};
