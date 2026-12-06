function stream(entry) {
  for (const value of [entry.url_video_hd, entry.url_video, entry.url_video_low]) {
    if (typeof value !== "string" || !value) continue;
    try {
      const url = new URL(value);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && /\.(mp4|m3u8)$/i.test(url.pathname)) {
        return { url: url.href, extension: url.pathname.toLowerCase().split(".").at(-1) };
      }
    } catch {
      // Some catalog records have no direct stream link.
    }
  }
}

async function broadcasts(follow, count) {
  const colon = follow.indexOf(":");
  const channel = colon > 0 ? follow.slice(0, colon).trim() : "";
  const show = (channel ? follow.slice(colon + 1) : follow).trim();
  if (!show) throw new Error("Each follow needs a show name");
  const queries = [{ fields: ["topic"], query: show }];
  if (channel) queries.push({ fields: ["channel"], query: channel });
  const response = await fetch("https://mediathekviewweb.de/api/query", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ queries, sortBy: "timestamp", sortOrder: "desc", future: false, size: count }),
  });
  if (!response.ok) throw new Error(`MediathekViewWeb answered ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data.result?.results)) throw new Error("MediathekViewWeb returned an invalid programme list");
  return data.result.results;
}

export default {
  async items({ config, last_sync }) {
    if (!Number.isInteger(config.count) || config.count < 1 || config.count > 50) throw new Error("Latest episodes per follow must be between 1 and 50");
    const items = new Map();
    const links = {};
    for (const follow of new Set(config.shows.map((value) => value.trim()).filter(Boolean))) {
      const entries = await broadcasts(follow, config.count);
      for (const entry of [...entries].reverse()) {
        const media = stream(entry);
        if (!media || !entry.id || !entry.title || !entry.channel || !entry.topic || !(entry.timestamp > 0)) continue;
        const key = hash("sha256", `${entry.channel}\n${entry.topic}`);
        const id = `mv-${hash("sha256", entry.id)}`;
        if (items.has(id)) continue;
        const date = new Date(entry.timestamp * 1000).toISOString().slice(0, 10);
        const season = Number(date.slice(0, 4));
        const counter = `counter:${key}:${season}`;
        let episode = storage.get(`episode:${id}`);
        if (episode === undefined) {
          episode = (storage.get(counter) ?? 0) + 1;
          storage.set(counter, episode);
          storage.set(`episode:${id}`, episode);
        }
        links[id] = media.url;
        items.set(id, {
          id, path: `mediathek/${key}/${id}.${media.extension}`, kind: "episode", name: key, season, episode,
          release: `mediathek:${key}:${season}`,
          display: { title: entry.title, summary: entry.description, date, show: { title: `${entry.topic} (${entry.channel})` } },
        });
      }
    }
    if (!items.size) throw new Error("No playable MediathekViewWeb episodes matched your follows");
    const prior = storage.get("playback");
    storage.set("playback", { since: last_sync, current: links, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    return [...items.values()];
  },

  open(id) {
    const stored = storage.get("playback");
    const url = stored?.current[id] ?? stored?.previous?.[id];
    if (!url) throw new Error("This episode is no longer in the MediathekViewWeb listing");
    return { url };
  },
};
