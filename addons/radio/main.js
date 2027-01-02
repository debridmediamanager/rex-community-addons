// all.api.radio-browser.info names every server Radio Browser runs (its DNS answers with each of
// them); de1 is the one its SRV record lists. nl1 and at1 no longer resolve (2026-12-06).
const SERVERS = ["all.api.radio-browser.info", "de1.api.radio-browser.info"];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function webLink(value, base) {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // The directory can contain incomplete or obsolete links.
  }
}

// rex plays a live channel's first audio stream, so a master playlist handed over whole plays
// its first variant (96 kbit/s where 192 is offered). The master is cut to its highest-bandwidth
// variant, with only the renditions of that variant's groups, every link absolute.
function bestVariant(text, base) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") return undefined;
  const head = [];
  const media = [];
  let best;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const uri = webLink(lines[i + 1], base);
      i += 1;
      if (!uri) continue;
      const bandwidth = Number(/[:,]BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0);
      if (!best || bandwidth > best.bandwidth) best = { line, uri, bandwidth };
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      media.push(line);
    } else if (/^#EXT-X-(VERSION|INDEPENDENT-SEGMENTS)\b/.test(line)) {
      head.push(line);
    }
  }
  if (!best) return undefined;
  const kept = [];
  for (const line of media) {
    const type = /[:,]TYPE=([A-Z-]+)/.exec(line)?.[1];
    const group = /[:,]GROUP-ID="([^"]*)"/.exec(line)?.[1];
    if (!type || group === undefined || new RegExp(`[:,]${type}="([^"]*)"`).exec(best.line)?.[1] !== group) continue;
    const uri = /URI="([^"]*)"/.exec(line)?.[1];
    if (uri === undefined) {
      kept.push(line);
      continue;
    }
    const absolute = webLink(uri, base);
    if (absolute) kept.push(line.replace(/URI="[^"]*"/, `URI="${absolute}"`));
  }
  return ["#EXTM3U", ...head, ...kept, best.line, best.uri, ""].join("\n");
}

// Whether an answer is a playlist to read: an HLS type, text, or a link to an .m3u8 whose server
// names no type or a generic one. Anything else is a stream itself (Icecast MP3, AAC), whose body
// never ends: reading it would hold the sync until 16 MB had arrived.
function isPlaylist(response, url) {
  const type = String(response.headers?.["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type.includes("mpegurl") || type.startsWith("text/")) return true;
  let path = "";
  try {
    path = new URL(response.url || url).pathname;
  } catch {
    // Not a link to judge by its path.
  }
  return /\.m3u8?$/i.test(path) && (!type || type === "application/octet-stream");
}

// Where a station plays from, read again at each sync: its master cut to the best variant, or
// its own media playlist. A stream that isn't a playlist is not read: its link goes to ffprobe.
async function streamOf(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the stream answered HTTP ${response.status}`);
  if (!isPlaylist(response, url)) return { url };
  const text = await response.text();
  if (!/^\uFEFF?\s*#EXTM3U/.test(text)) throw new Error("the stream is not an HLS playlist");
  const playlist = bestVariant(text, response.url || url);
  return playlist ? { url, playlist } : { url };
}

// One station listed under two links to the same playlist file: http and https, .m3u and .m3u8,
// or another query string after it (RTP's ?DVR, Radio France's ?id=, session tokens). A query
// on a link that names no playlist file is kept: there it picks the station (?gs=9104, ?s=vixa).
function streamKey(url) {
  const link = new URL(url);
  if (/\.m3u8?$/i.test(link.pathname)) return `${link.host}${link.pathname.replace(/\.m3u8?$/i, "")}`;
  return `${link.host}${link.pathname}${link.search}`;
}

const source = (stream) => (stream.playlist ? { playlist: stream.playlist } : stream.url);
const same = (a, b) => a?.url === b.url && a?.playlist === b.playlist;
// Stored stations: raised when what a probe is made of changes, so each station is probed again.
const PLAYBACK = "playback:2";
// How many stations the search no longer finds keep their number.
const KEPT_NUMBERS = 1000;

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
    const prior = storage.get(PLAYBACK);
    const numbers = storage.get("numbers") ?? {};
    let next = storage.get("last_number") ?? 0;
    const items = [];
    const warnings = [];
    const seen = new Set();
    // Every station this sync came to, played or not: a station whose stream fails for a while
    // keeps its number.
    const reached = new Set();
    const guideInterval = 12 * 60 * 60;
    const now = Math.floor(Date.now() / 1000 / guideInterval) * guideInterval;

    for (let offset = 0; offset < 1000 && items.length < limit; offset += query.limit) {
      const page = await stations(new URLSearchParams({ ...query, offset }));
      for (const station of page) {
        const id = station.stationuuid;
        const title = station.name?.trim();
        const url = webLink(station.url_resolved);
        if (UUID.test(id ?? "")) reached.add(id);
        if (station.hls !== 1 || !UUID.test(id ?? "") || !title || !url || seen.has(streamKey(url)) || current[id]) continue;
        seen.add(streamKey(url));
        let stream;
        try {
          stream = await streamOf(url);
        } catch (error) {
          warnings.push(`${title}: ${error.message}`);
          continue;
        }
        const previous = prior?.current?.[id] ?? prior?.previous?.[id];
        let probe = same(previous, stream) ? previous.probe : undefined;
        if (!probe) {
          try {
            probe = await ffprobe(source(stream));
          } catch (error) {
            if (/not available/.test(error.message)) throw new Error(`Stations can't be checked: ${error.message}`);
            warnings.push(`${title}: the stream could not be checked: ${error.message}`);
            continue;
          }
        }
        if (probe.format?.format_name !== "hls" || Number(probe.format.duration) > 0) {
          warnings.push(`${title}: expected a live HLS stream`);
          continue;
        }
        if (!probe.streams?.some((stream) => stream.codec_type === "audio") ||
            probe.streams?.some((stream) => stream.codec_type === "video")) {
          warnings.push(`${title}: not an audio-only station`);
          continue;
        }

        numbers[id] ??= `900.${++next}`;
        current[id] = { ...stream, probe };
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
    if (!items.length) {
      const shown = warnings.slice(0, 3).join("; ");
      const more = warnings.length > 3 ? ` (and ${warnings.length - 3} more)` : "";
      throw new Error(`No playable audio-only HLS radio stations matched your settings${shown ? `: ${shown}${more}` : ""}`);
    }
    // A station the search misses has its number again when it comes back. Past KEPT_NUMBERS the
    // oldest are forgotten; last_number keeps them from being given to another station.
    const order = ([, number]) => Number(number.slice("900.".length));
    const missed = Object.entries(numbers).filter(([station]) => !reached.has(station)).sort((a, b) => order(b) - order(a));
    for (const [station] of missed.slice(KEPT_NUMBERS)) delete numbers[station];
    storage.set("numbers", numbers);
    storage.set("last_number", next);
    storage.set(PLAYBACK, { since: last_sync, current, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    storage.delete("playback");
    return { items, warnings };
  },

  // The master is cut again at each open: its variant links can carry session or expiry tokens
  // (Pluto's, CDN-signed ones) that the copy stored at the last sync, hours ago, no longer
  // passes. The cut picks the same variant as the probe did; the stored copy is kept for when
  // the stream doesn't answer.
  async open(id) {
    const playback = storage.get(PLAYBACK);
    // Or stored before the playlists were cut, until the next sync.
    const before = storage.get("playback");
    const station = playback?.current?.[id] ?? playback?.previous?.[id] ?? before?.current?.[id] ?? before?.previous?.[id];
    if (!station) throw new Error("This station is no longer in the selection");
    try {
      const stream = await streamOf(station.url);
      return stream.playlist ? { playlist: stream.playlist } : { url: stream.url };
    } catch (error) {
      console.warn(`${station.url}: ${error.message}; playing the playlist from the last sync`);
      return station.playlist ? { playlist: station.playlist } : { url: station.url };
    }
  },
};
