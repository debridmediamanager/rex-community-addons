const API = "https://images-api.nasa.gov";

async function nasa(path) {
  const response = await fetch(`${API}${path}`);
  if (!response.ok) throw new Error(`NASA Image and Video Library answered ${response.status}`);
  const result = await response.json();
  if (!Array.isArray(result.collection?.items)) throw new Error("NASA returned an invalid media list");
  return result.collection.items;
}

function assetLink(href, extension) {
  if (typeof href !== "string" || !/^https?:\/\//i.test(href)) return undefined;
  const url = new URL(href);
  if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && url.hostname === "images-assets.nasa.gov" &&
      url.pathname.toLowerCase().endsWith(extension)) return `https://${url.hostname}${url.pathname}${url.search}`;
}

function quality(url) {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith("~large.mp4")) return 4;
  if (path.endsWith("~orig.mp4")) return 3;
  if (path.endsWith("~medium.mp4")) return 2;
  return 1;
}

export default {
  async items({ config }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Videos per topic must be between 1 and 50");
    const items = new Map();
    for (const topic of new Set(config.topics.map((value) => value.trim()).filter(Boolean))) {
      const query = new URLSearchParams({ q: topic, media_type: "video", page_size: limit });
      for (const hit of await nasa(`/search?${query}`)) {
        const video = hit.data?.find((entry) => entry.media_type === "video");
        if (!video?.nasa_id || !video.title) continue;
        const id = video.nasa_id;
        if (items.has(id)) {
          items.get(id).collections.push(topic);
          continue;
        }
        const links = hit.links ?? [];
        const thumb = assetLink(links.find((link) => link.rel === "preview")?.href, ".jpg");
        const captions = assetLink(links.find((link) => link.rel === "captions")?.href, ".srt");
        const key = hash("sha256", id);
        if (captions) storage.set(`caption:${key}`, captions);
        const date = video.date_created?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
        items.set(id, {
          id, path: `nasa/${key}/nasa-${key}.mp4`, kind: "movie", collections: [topic],
          display: { title: video.title, summary: video.description, date, thumb },
        });
      }
    }
    if (!items.size) throw new Error("No NASA videos matched your topics");
    return [...items.values()];
  },

  async open(id) {
    const assets = await nasa(`/asset/${encodeURIComponent(id)}`);
    const urls = assets.map((asset) => assetLink(asset.href, ".mp4")).filter(Boolean);
    const url = urls.sort((a, b) => quality(b) - quality(a))[0];
    if (!url) throw new Error("NASA has no playable MP4 for this video");
    return { url };
  },

  subtitles(query) {
    if (query.languages.length && !query.languages.some((lang) => /^en(?:g|-|$)/i.test(lang))) return [];
    const key = query.filename?.match(/(?:^|[\\/])nasa-([a-f0-9]{64})\.mp4$/)?.[1];
    return key && storage.get(`caption:${key}`) ? [{ id: key, lang: "en", provider: "NASA", format: "srt" }] : [];
  },

  subtitle(id) {
    const url = storage.get(`caption:${id}`);
    if (!url) throw new Error("NASA did not supply a caption file for this video");
    return { url };
  },
};
