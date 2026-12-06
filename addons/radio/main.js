const SERVERS = ["de1.api.radio-browser.info", "nl1.api.radio-browser.info", "at1.api.radio-browser.info"];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function webLink(value) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // The directory can contain incomplete or obsolete links.
  }
}

async function stations(query) {
  for (const host of SERVERS) {
    try {
      const response = await fetch(`https://${host}/json/stations/search?${query}`);
      if (!response.ok) continue;
      const results = await response.json();
      if (Array.isArray(results)) return results;
    } catch (error) {
      console.warn(`${host}: ${error.message}`);
    }
  }
  throw new Error("Radio Browser is unavailable");
}

export default {
  async items({ config, last_sync }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error("Maximum stations must be between 1 and 30");
    const query = { hidebroken: "true", order: "votes", reverse: "true", limit: 250 };
    if (config.country?.trim()) {
      query.countrycode = config.country.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(query.countrycode)) throw new Error("Use a two-letter country code");
    }
    if (config.language?.trim()) query.language = config.language.trim();
    if (config.station?.trim()) query.name = config.station.trim();

    const current = {};
    const prior = storage.get("playback");
    const numbers = storage.get("numbers") ?? {};
    let next = storage.get("last_number") ?? 0;
    const items = [];
    const warnings = [];
    const seen = new Set();
    const guideInterval = 12 * 60 * 60;
    const now = Math.floor(Date.now() / 1000 / guideInterval) * guideInterval;

    for (let offset = 0; offset < 1000 && items.length < limit; offset += query.limit) {
      const page = await stations(new URLSearchParams({ ...query, offset }));
      for (const station of page) {
        const id = station.stationuuid;
        const title = station.name?.trim();
        const url = webLink(station.url_resolved);
        if (station.hls !== 1 || !UUID.test(id ?? "") || !title || !url || seen.has(url) || current[id]) continue;
        seen.add(url);
        const previous = prior?.current?.[id] ?? prior?.previous?.[id];
        let probe = previous?.url === url ? previous.probe : undefined;
        if (!probe) {
          try {
            probe = await ffprobe(url);
          } catch {
            warnings.push(`${title}: the stream could not be checked`);
            continue;
          }
        }
        if (probe.format?.format_name !== "hls" || Number(probe.format.duration) > 0 ||
            !probe.streams?.some((stream) => stream.codec_type === "audio") ||
            probe.streams?.some((stream) => stream.codec_type === "video")) continue;

        numbers[id] ??= `900.${++next}`;
        current[id] = { url, probe };
        const guide = [-1, 0, 1, 2].map((step) => ({
          start: now + step * guideInterval, end: now + (step + 1) * guideInterval, title, categories: ["Music"],
        }));
        items.push({
          id, path: `radio/${id}.m3u8`, name: title,
          display: { title, thumb: webLink(station.favicon) }, media_info: probe,
          channel: { number: numbers[id], title, guide },
        });
        if (items.length === limit) break;
      }
      if (page.length < query.limit) break;
    }
    if (!items.length) throw new Error("No playable audio-only HLS radio stations matched your settings");
    storage.set("numbers", numbers);
    storage.set("last_number", next);
    storage.set("playback", { since: last_sync, current, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    return { items, warnings };
  },

  open(id) {
    const playback = storage.get("playback");
    const station = playback?.current[id] ?? playback?.previous?.[id];
    if (!station) throw new Error("This station is no longer in the selection");
    return { url: station.url };
  },
};
