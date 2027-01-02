function webUrl(value, base) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Ignore links that can't be opened.
  }
}

function stream(entry) {
  for (const value of [entry.url_video_hd, entry.url_video, entry.url_video_low]) {
    const url = webUrl(value);
    if (url && /\.(mp4|m3u8)$/i.test(url.pathname)) {
      return { url: url.href, extension: url.pathname.toLowerCase().split(".").at(-1) };
    }
  }
}

/**
 * An HLS master playlist cut down to its best variant, with every link absolute. rex converts
 * an HLS title through FFmpeg, which takes the master's first variant (768x432 on ARTE), so the
 * master is never handed over whole. Audio kept apart (ARTE's `EXT-X-MEDIA` groups) stays.
 * At the same size an H.264 variant beats HEVC, which fewer Plex clients play.
 */
function bestVariant(text, base) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") return undefined;
  const kept = [];
  let best;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const uri = webUrl(lines[i + 1], base)?.href;
      i += 1;
      if (!uri) continue;
      const [, width = 0, height = 0] = /RESOLUTION=(\d+)x(\d+)/.exec(line) ?? [];
      const pixels = Number(width) * Number(height);
      const bandwidth = Number(/BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0);
      const avc = /CODECS="[^"]*avc1/i.test(line) || !/CODECS=/i.test(line) ? 1 : 0;
      const rank = [pixels, avc, bandwidth];
      const differs = best ? rank.findIndex((value, n) => value !== best.rank[n]) : -1;
      if (!best || (differs >= 0 && rank[differs] > best.rank[differs])) best = { line, uri, rank };
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const uri = /URI="([^"]*)"/.exec(line)?.[1];
      if (uri === undefined) {
        kept.push(line);
        continue;
      }
      const absolute = webUrl(uri, base)?.href;
      if (absolute) kept.push(line.replace(/URI="[^"]*"/, `URI="${absolute}"`));
    } else if (/^#EXT-X-(VERSION|INDEPENDENT-SEGMENTS)\b/.test(line)) {
      kept.push(line);
    }
  }
  if (!best) return undefined;
  return { playlist: ["#EXTM3U", ...kept, best.line, best.uri, ""].join("\n") };
}

/** Where an HLS title plays from: its master cut to the best variant, else the link itself. */
async function playable(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return bestVariant(await response.text(), response.url || url) ?? { url };
}

// How long one sync spends probing new HLS titles; the rest are probed by the next sync.
const PROBE_BUDGET_MS = 10 * 60 * 1000;

/**
 * An HLS title's probe, of exactly what open() hands rex. rex-addons keeps the probe it made of
 * a title for good, and 1.0 handed over the whole master (six pictures and the sound at index
 * 6), so a title probed then would ask the cut playlist for streams it no longer has. A probe
 * the addon sends replaces it, as rex takes an `.m3u8` title's new streams.
 */
async function probeHls(items, links) {
  const started = Date.now();
  const wanted = new Set();
  for (const item of items.values()) {
    if (!item.path.endsWith(".m3u8")) continue;
    const key = `probe:${item.id}`;
    wanted.add(key);
    let probe = storage.get(key);
    if (!probe && Date.now() - started < PROBE_BUDGET_MS) {
      try {
        probe = await ffprobe(await playable(links[item.id]));
        if (Array.isArray(probe?.streams) && probe.streams.length) storage.set(key, probe);
        else probe = undefined;
      } catch (error) {
        console.warn(`${item.display.title}: ${error.message}`);
      }
    }
    if (probe) item.media_info = probe;
  }
  for (const key of storage.keys("probe:")) if (!wanted.has(key)) storage.delete(key);
}

/** The last Sunday of a month (1-12) of a year, as a UTC day of the month. */
function lastSunday(year, month) {
  const last = new Date(Date.UTC(year, month, 0));
  return last.getUTCDate() - last.getUTCDay();
}

/**
 * The calendar day a broadcast aired in Germany, `YYYY-MM-DD`: Central European Time, and
 * summer time from the last Sunday of March 01:00 UTC to the last Sunday of October 01:00 UTC.
 * QuickJS has no Intl, so the EU rule is worked out here.
 */
function berlinDate(seconds) {
  const utc = new Date(seconds * 1000);
  const year = utc.getUTCFullYear();
  const summerStart = Date.UTC(year, 2, lastSunday(year, 3), 1);
  const summerEnd = Date.UTC(year, 9, lastSunday(year, 10), 1);
  const offset = utc.getTime() >= summerStart && utc.getTime() < summerEnd ? 2 : 1;
  return new Date(utc.getTime() + offset * 3600 * 1000).toISOString().slice(0, 10);
}

// A version of a broadcast made for accessibility: MediathekViewWeb lists it beside the broadcast
// itself, on the same topic at the same time, as "(Audiodeskription)", "(mit Untertitel)" and the like.
const VERSION = /\(\s*(?:mit\s+)?(?:Audiodeskription|Untertiteln?|Gebärdensprache|Hörfassung)\s*\)/i;

const playableEntry = (entry) => Boolean(stream(entry) && entry.id && entry.title && entry.channel && entry.topic && entry.timestamp > 0);
const idOf = (entry) => `mv-${hash("sha256", entry.id)}`;

/**
 * One entry per broadcast (channel, topic and air time): one already numbered, so the title in
 * Plex stays, and of those or else of all the one without an accessibility suffix, else the
 * first listed.
 */
function oneEach(entries, known) {
  const broadcasts = new Map();
  for (const entry of entries) {
    const at = `${entry.channel}\n${entry.topic}\n${entry.timestamp}`;
    if (!broadcasts.has(at)) broadcasts.set(at, []);
    broadcasts.get(at).push(entry);
  }
  const rank = (entry) => (known.has(idOf(entry)) ? 0 : 2) + (VERSION.test(entry.title) ? 1 : 0);
  return [...broadcasts.values()].map((versions) => versions.reduce((best, entry) => (rank(entry) < rank(best) ? entry : best)));
}

async function broadcasts(follow, count, known) {
  const colon = follow.indexOf(":");
  const channel = colon > 0 ? follow.slice(0, colon).trim() : "";
  const show = (channel ? follow.slice(colon + 1) : follow).trim();
  if (!show) throw new Error("Each follow needs a show name");
  const queries = [{ fields: ["topic"], query: show }];
  if (channel) queries.push({ fields: ["channel"], query: channel });
  // MediathekViewWeb matches the words of a topic, so "Terra X" also finds Terra Xplore and
  // Terra X History. Ask for more than wanted and keep the show of exactly that name if it's there.
  const size = Math.min(500, Math.max(200, count * 10));
  const response = await fetch("https://mediathekviewweb.de/api/query", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ queries, sortBy: "timestamp", sortOrder: "desc", future: false, size }),
  });
  if (!response.ok) throw new Error(`MediathekViewWeb answered ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data.result?.results)) throw new Error("MediathekViewWeb returned an invalid programme list");
  const results = data.result.results;
  const name = show.toLowerCase();
  const exact = results.filter((entry) => typeof entry.topic === "string" && entry.topic.trim().toLowerCase() === name);
  return oneEach((exact.length ? exact : results).filter(playableEntry), known).slice(0, count);
}

/**
 * The numbers a season's episodes already have, by id, and the highest it gave: version 1.2's
 * own, else what 1.1 showed (its air-order numbers from `base`) or the highest 1.0 gave.
 */
function storedNumbers(release) {
  const own = storage.get(`numbers:${release}`);
  if (own) return own;
  const numbers = {};
  const older = storage.get(`season:${release}`);
  if (older?.aired) {
    Object.entries(older.aired).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .forEach(([id], index) => (numbers[id] = (older.base ?? 0) + index + 1));
  }
  const counter = storage.get(`counter:${release.slice("mediathek:".length)}`);
  const last = Math.max(0, ...Object.values(numbers), Number.isInteger(counter) ? counter : 0);
  return { numbers, last };
}

/** Every id some season has numbered, so a broadcast keeps the version it was listed as. */
function numberedIds() {
  const ids = new Set();
  for (const key of storage.keys("numbers:")) for (const id of Object.keys(storage.get(key)?.numbers ?? {})) ids.add(id);
  for (const key of storage.keys("season:")) for (const id of Object.keys(storage.get(key)?.aired ?? {})) ids.add(id);
  for (const key of storage.keys("episode:")) ids.add(key.slice("episode:".length));
  return ids;
}

/**
 * Numbers each episode once, for good: an episode keeps the number it was first given, and the
 * new ones of a sync take the next numbers of their season, in the order they aired. An episode
 * that leaves takes its number with it, so no other episode moves, and has it again when it comes
 * back. A season keeps the highest number it gave, listed or not, so a number is never given twice.
 */
function numberEpisodes(items, airedAt) {
  const seasons = new Map();
  for (const item of items.values()) {
    if (!seasons.has(item.release)) seasons.set(item.release, []);
    seasons.get(item.release).push(item);
  }
  // 1.0 kept each episode's number without its season: they wait here for the episode to be listed.
  const old = storage.get(OLD_NUMBERS) ?? { numbers: {}, last: 0, seen: 0 };
  for (const key of storage.keys("episode:")) old.numbers[key.slice("episode:".length)] = storage.get(key);
  for (const [release, episodes] of seasons) {
    const { numbers, last: before } = storedNumbers(release);
    let last = before;
    const given = new Set(Object.values(numbers));
    for (const { id } of episodes) {
      const number = old.numbers[id];
      delete old.numbers[id];
      if (Number.isInteger(numbers[id]) || !Number.isInteger(number) || given.has(number)) continue;
      numbers[id] = number;
      given.add(number);
      last = Math.max(last, number);
    }
    const fresh = episodes.filter((item) => !Number.isInteger(numbers[item.id]))
      .sort((a, b) => airedAt.get(a.id) - airedAt.get(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const item of fresh) numbers[item.id] = ++last;
    for (const item of episodes) item.episode = numbers[item.id];
    storage.set(`numbers:${release}`, { numbers, last, seen: Date.now() });
  }
  if (Object.keys(old.numbers).length) storage.set(OLD_NUMBERS, old);
  else storage.delete(OLD_NUMBERS);
  // Take over what versions before 1.2 kept of the seasons nothing was listed of.
  for (const key of [...storage.keys("season:"), ...storage.keys("counter:")]) {
    const release = key.startsWith("season:") ? key.slice("season:".length) : `mediathek:${key.slice("counter:".length)}`;
    if (!storage.get(`numbers:${release}`)) storage.set(`numbers:${release}`, storedNumbers(release));
  }
  forgetNumbers(items);
  for (const key of [...storage.keys("season:"), ...storage.keys("episode:"), ...storage.keys("counter:")]) storage.delete(key);
}

// Numbers kept of episodes no longer listed, about 80 bytes each.
const KEPT_NUMBERS = 20000;
// The numbers 1.0 gave episodes not listed since the update; the first to be forgotten.
const OLD_NUMBERS = "numbers:old";

/** Past KEPT_NUMBERS, forgets the numbers of the seasons listed longest ago, lowest first. Each
 * season's highest number stays, so a forgotten one is never given to another episode. */
function forgetNumbers(items) {
  const seasons = storage.keys("numbers:").map((key) => ({ key, ...storage.get(key) })).sort((a, b) => (a.seen ?? 0) - (b.seen ?? 0));
  let over = seasons.reduce((sum, { numbers }) => sum + Object.keys(numbers).filter((id) => !items.has(id)).length, 0) - KEPT_NUMBERS;
  for (const { key, ...season } of seasons) {
    if (over <= 0) break;
    const gone = Object.keys(season.numbers).filter((id) => !items.has(id))
      .sort((a, b) => season.numbers[a] - season.numbers[b]).slice(0, over);
    for (const id of gone) delete season.numbers[id];
    over -= gone.length;
    storage.set(key, season);
  }
}

export default {
  async items({ config, last_sync }) {
    if (!Number.isInteger(config.count) || config.count < 1 || config.count > 50) throw new Error("Latest episodes per follow must be between 1 and 50");
    const items = new Map();
    const airedAt = new Map();
    const links = {};
    const known = numberedIds();
    for (const follow of new Set(config.shows.map((value) => value.trim()).filter(Boolean))) {
      const entries = await broadcasts(follow, config.count, known);
      for (const entry of entries) {
        const media = stream(entry);
        const key = hash("sha256", `${entry.channel}\n${entry.topic}`);
        const id = idOf(entry);
        if (items.has(id)) continue;
        const date = berlinDate(entry.timestamp);
        const season = Number(date.slice(0, 4));
        links[id] = media.url;
        airedAt.set(id, entry.timestamp);
        items.set(id, {
          id, path: `mediathek/${key}/${id}.${media.extension}`, kind: "episode", name: key, season,
          release: `mediathek:${key}:${season}`,
          display: { title: entry.title, summary: entry.description, date, show: { title: `${entry.topic} (${entry.channel})` } },
        });
      }
    }
    if (!items.size) throw new Error("No playable MediathekViewWeb episodes matched your follows");
    numberEpisodes(items, airedAt);
    await probeHls(items, links);
    const prior = storage.get("playback");
    storage.set("playback", { since: last_sync, current: links, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    return [...items.values()];
  },

  async open(id) {
    const stored = storage.get("playback");
    const url = stored?.current[id] ?? stored?.previous?.[id];
    if (!url) throw new Error("This episode is no longer in the MediathekViewWeb listing");
    return /\.m3u8$/i.test(new URL(url).pathname) ? playable(url) : { url };
  },
};
