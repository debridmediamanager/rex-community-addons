const channelNumber = /^[a-z\d][a-z\d._-]*$/i;
const entities = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
const OWNCAST = "https://owncast.directory/api/iptv";

function webLink(value, base) {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // An invalid URL cannot be used for a channel or picture.
  }
}

// rex converts a live channel by kind (FFmpeg's first video and first audio stream), so a master
// playlist handed over whole plays its first variant: 360p on ARD's, nothing at all where that
// one has no picture size. The master is cut to its best variant: the largest picture (a variant
// without a size never wins over one with it), then the highest bandwidth, with only the
// renditions (audio, subtitles) of that variant's groups, every link absolute.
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
      const [, width = 0, height = 0] = /RESOLUTION=(\d+)x(\d+)/.exec(line) ?? [];
      const pixels = Number(width) * Number(height);
      const bandwidth = Number(/[:,]BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0);
      if (!best || pixels > best.pixels || (pixels === best.pixels && bandwidth > best.bandwidth)) {
        best = { line, uri, pixels, bandwidth };
      }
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

function m3u(text, base) {
  if (!/^\s*#EXTM3U\b/i.test(text)) throw new Error("Expected an extended M3U playlist");
  const channels = [];
  let channel;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("#EXTINF:")) {
      // Owncast puts a comma between the duration and its first attribute.
      const field = line.replace(/^(#EXTINF:-?\d+)\s*,(?=\s*tvg-[\w-]+=)/i, "$1 ");
      const match = field.match(/^#EXTINF:((?:"[^"]*"|'[^']*'|[^,"'])*)\s*,\s*(.+)$/);
      if (!match) { channel = undefined; continue; }
      const attrs = Object.fromEntries([...match[1].matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)]
        .map(([, key, double, single]) => [key.toLowerCase(), double ?? single]));
      channel = {
        title: match[2], guideId: attrs["tvg-id"], group: attrs["group-title"],
        tags: attrs["tvg-tags"]?.split(",").map((tag) => tag.trim().toLowerCase()),
        number: attrs["tvg-chno"] ?? attrs["channel-number"], logo: webLink(attrs["tvg-logo"], base),
      };
    } else if (channel && line && !line.startsWith("#")) {
      const url = webLink(line, base);
      if (url) channels.push({ ...channel, url });
      channel = undefined;
    }
  }
  return channels;
}

function xmlText(text) {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, cdata, entity) => {
    if (cdata !== undefined) return cdata;
    if (Object.hasOwn(entities, entity)) return entities[entity];
    if (entity[0] !== "#") return whole;
    const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  }).trim();
}

function attribute(text, key) {
  const match = text.match(new RegExp(`(?:^|\\s)${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return match && xmlText(match[1] ?? match[2]);
}

function xmlTime(value) {
  const date = value?.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-]\d{2})(\d{2}))?$/);
  if (!date) return NaN;
  const [, year, month, day, hour, minute, seconds = "00", hours, minutes] = date;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${seconds}${hours ? `${hours}:${minutes}` : "Z"}`) / 1000;
}

// Whether a guide is a whole XMLTV document: <tv> at its start and </tv> at its end. A regular
// expression over the whole text runs out of memory in rex-addons on a guide over a few MB.
function completeGuide(text) {
  const start = text.slice(0, 4096).replace(/^\uFEFF/, "")
    .replace(/^\s*(?:<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*/i, "");
  const end = text.lastIndexOf("</tv>");
  return /^<tv[\s>]/.test(start) && end >= 0 && !text.slice(end + 5).trim();
}

function guideByChannel(text, channelIds, base) {
  if (!completeGuide(text)) throw new Error("Expected a complete XMLTV guide in XML format");
  const guides = new Map();
  const now = Date.now() / 1000;
  for (const [, attrs, entry] of text.matchAll(/<programme\s+([^>]*)>([\s\S]*?)<\/programme\s*>/g)) {
    const id = attribute(attrs, "channel");
    if (!channelIds.has(id)) continue;
    const start = xmlTime(attribute(attrs, "start"));
    const end = xmlTime(attribute(attrs, "stop"));
    const title = xmlText(entry.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/)?.[1] ?? "");
    if (!title || !(start < end) || end < now - 10800 || start > now + 604800) continue;
    const summary = xmlText(entry.match(/<desc(?:\s[^>]*)?>([\s\S]*?)<\/desc>/)?.[1] ?? "") || undefined;
    const categories = [...entry.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/g)]
      .map(([, category]) => xmlText(category)).filter(Boolean);
    const thumb = webLink(attribute(entry.match(/<icon\s+([^>]*)>/)?.[1] ?? "", "src"), base);
    const number = [...entry.matchAll(/<episode-num\s+([^>]*)>([^<]*)<\/episode-num>/g)]
      .find(([, attrs]) => attribute(attrs, "system") === "xmltv_ns")?.[2]
      .match(/^\s*(\d+)(?:\/\d+)?\s*\.\s*(\d+)(?:\/\d+)?/);
    const programme = { start, end, title, summary, categories, thumb, previously_shown: /<previously-shown\b/.test(entry) };
    if (number) Object.assign(programme, { type: "episode", show: title, season: Number(number[1]) + 1, episode: Number(number[2]) + 1 });
    const subtitle = xmlText(entry.match(/<sub-title(?:\s[^>]*)?>([\s\S]*?)<\/sub-title>/)?.[1] ?? "");
    if (number && subtitle) programme.title = subtitle;
    if (!guides.has(id)) guides.set(id, []);
    guides.get(id).push(programme);
  }
  return guides;
}

async function getText(value, label) {
  const url = webLink(value);
  if (!url) throw new Error(`Use an HTTP or HTTPS ${label} URL`);
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { text: await response.text(), base: response.url || url };
  } catch (error) {
    throw new Error(`${label}: ${error.message}`);
  }
}

// The guide, or why it can't be read: a guide that fails leaves the channels without one.
async function readGuide(value, channelIds) {
  const url = webLink(value);
  if (!url) throw new Error("Use an HTTP or HTTPS XMLTV guide URL");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = await response.bytes();
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    throw new Error("compressed (.gz) guides aren't supported; use the guide's XML URL");
  }
  return guideByChannel(new TextDecoder().decode(bytes), channelIds, response.url || url);
}

// Whether an answer is a playlist to read: an HLS type, text, or a link to an .m3u8 whose server
// names no type or a generic one (some CDNs serve masters as application/octet-stream). Anything
// else is a stream itself (Icecast MP3, MPEG-TS), whose body never ends: reading it held a sync
// for 17 minutes until 16 MB had arrived.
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

// Where a channel plays from, read again at each sync so a stream that is gone leaves the
// lineup: a master playlist cut to its best variant, or the stream's own media playlist. A
// stream that isn't a playlist is not read: its link goes to ffprobe as it is.
async function streamOf(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the stream answered HTTP ${response.status}`);
  if (!isPlaylist(response, url)) return { url };
  const text = await response.text();
  if (!/^\uFEFF?\s*#EXTM3U/.test(text)) throw new Error("the stream is not an HLS playlist");
  const playlist = bestVariant(text, response.url || url);
  return playlist ? { url, playlist } : { url };
}

const channelId = (channel, owncast) => hash("sha256", owncast ? `owncast:${channel.url}` : channel.guideId || channel.url);
const source = (stream) => (stream.playlist ? { playlist: stream.playlist } : stream.url);
const same = (a, b) => a?.url === b.url && a?.playlist === b.playlist;
// Stored channels: raised when what a probe is made of changes, so each channel is probed again.
const PLAYBACK = "playback:2";
// The last guide that loaded, per channel: rex replaces a channel's guide with each push, so a
// guide that fails once would empty Live TV until the next sync that reads it.
const GUIDE = "guide";
// How far ahead the kept copy reaches, which keeps it small in storage.
const KEPT_AHEAD = 2 * 24 * 60 * 60;

// The kept programmes of these channels that haven't ended, from the same guide link.
function keptGuide(link, channelIds) {
  const kept = storage.get(GUIDE);
  const guides = new Map();
  if (!kept || kept.link !== hash("sha256", link)) return guides;
  const now = Date.now() / 1000;
  for (const [id, programmes] of Object.entries(kept.channels ?? {})) {
    const upcoming = channelIds.has(id) ? programmes.filter((programme) => programme.end > now) : [];
    if (upcoming.length) guides.set(id, upcoming);
  }
  return guides;
}

function keepGuide(link, guides, items) {
  const now = Date.now() / 1000;
  const channels = {};
  for (const id of new Set(items.map((item) => item.guideId).filter(Boolean))) {
    const programmes = (guides.get(id) ?? []).filter((programme) => programme.end > now && programme.start < now + KEPT_AHEAD);
    if (programmes.length) channels[id] = programmes;
  }
  storage.set(GUIDE, { link: hash("sha256", link), channels });
}

// Why nothing is listed, with the first reasons channels were left out.
function nothingPlayable(reasons) {
  const shown = reasons.slice(0, 3).join("; ");
  const more = reasons.length > 3 ? ` (and ${reasons.length - 3} more)` : "";
  return new Error(`No playable live HLS channels were found in the selected M3U playlist${shown ? `: ${shown}${more}` : ""}`);
}

export default {
  async items({ config, last_sync }) {
    const limit = config.count;
    const first = config.first_number;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Maximum channels must be between 1 and 100");
    if (!Number.isInteger(first) || first < 1 || first > 99999) throw new Error("First channel number must be between 1 and 99999");
    const owncast = config.source === "owncast";
    if (!owncast && !config.playlist) throw new Error("Set M3U playlist URL first");
    const playlist = await getText(owncast ? OWNCAST : config.playlist, owncast ? "Owncast Directory" : "M3U playlist");
    const group = config.group?.trim().toLowerCase();
    const channels = m3u(playlist.text, playlist.base).filter((channel) => !group ||
      (owncast ? channel.tags?.includes(group) : channel.group?.toLowerCase() === group));
    const warnings = [];
    const reasons = [];
    let guides = new Map();
    let guideFailed = false;
    if (!owncast && config.guide) {
      const channelIds = new Set(channels.map((channel) => channel.guideId).filter(Boolean));
      try {
        guides = await readGuide(config.guide, channelIds);
      } catch (error) {
        guideFailed = true;
        guides = keptGuide(config.guide, channelIds);
        warnings.push(`XMLTV guide: ${error.message}; ${guides.size ? "the channels keep the programmes it had at the last sync" : "the channels are synced without a guide"}`);
      }
    }
    const prior = storage.get(PLAYBACK);
    const assigned = storage.get(`numbers:${first}`) ?? {};
    const numbers = new Set(channels.map((channel) => channel.number).filter((number) => channelNumber.test(number ?? "")));
    const used = new Set(Object.values(assigned));
    const seen = new Set();
    const current = {};
    const items = [];
    let next = first;
    const slot = 6 * 60 * 60;
    const now = Math.floor(Date.now() / 1000 / slot) * slot;
    for (const channel of channels) {
      const { title, guideId, url } = channel;
      const id = channelId(channel, owncast);
      if (seen.has(id)) continue;
      let stream;
      try {
        stream = await streamOf(url);
      } catch (error) {
        reasons.push(`${title}: ${error.message}`);
        continue;
      }
      const previous = prior?.current?.[id] ?? prior?.previous?.[id];
      let probe = same(previous, stream) ? previous.probe : undefined;
      if (!probe) {
        try {
          probe = await ffprobe(source(stream));
        } catch (error) {
          if (/not available/.test(error.message)) throw new Error(`Channels can't be checked: ${error.message}`);
          reasons.push(`${title}: the stream could not be checked: ${error.message}`);
          continue;
        }
      }
      if (probe.format?.format_name !== "hls" || Number(probe.format.duration) > 0) {
        reasons.push(`${title}: expected a live HLS stream`);
        continue;
      }
      let number = channel.number;
      if (!channelNumber.test(number ?? "") || items.some((item) => item.channel.number === number)) {
        number = assigned[id];
        if (!number || numbers.has(number)) {
          while (numbers.has(String(next)) || used.has(String(next))) next += 1;
          number = assigned[id] = String(next++);
          used.add(number);
        }
      }
      seen.add(id);
      current[id] = { ...stream, probe };
      const programme = owncast ? [0, 1, 2, 3].map((step) => ({
        start: now + step * slot, end: now + (step + 1) * slot, title,
      })) : guides.get(guideId);
      items.push({
        id, path: `iptv/${id}.m3u8`, name: title, display: { title, thumb: channel.logo }, media_info: probe,
        channel: { number, title, guide: programme },
      });
      if (items.length === limit) break;
    }
    if (!items.length) throw nothingPlayable(reasons);
    warnings.push(...reasons);
    storage.set(`numbers:${first}`, assigned);
    storage.set(PLAYBACK, { since: last_sync, current, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    storage.delete("playback");
    if (!owncast && config.guide) keepGuide(config.guide, guides, channels.filter((channel) => seen.has(channelId(channel, owncast))));
    else storage.delete(GUIDE);
    // A guide that failed is read again in an hour, not at the next sync six hours on.
    return guideFailed ? { items, warnings, sync_again_in: 3600 } : { items, warnings };
  },

  // The master is cut again at each open: its variant links can carry session or expiry tokens
  // (Pluto's, CDN-signed ones) that the copy stored at the last sync, hours ago, no longer
  // passes. The cut picks the same variant as the probe did; the stored copy is kept for when
  // the stream doesn't answer.
  async open(id) {
    const playback = storage.get(PLAYBACK);
    // Or stored before the playlists were cut, until the next sync.
    const before = storage.get("playback");
    const channel = playback?.current?.[id] ?? playback?.previous?.[id] ?? before?.current?.[id] ?? before?.previous?.[id];
    if (!channel) throw new Error("This channel is no longer in the playlist");
    try {
      const stream = await streamOf(channel.url);
      return stream.playlist ? { playlist: stream.playlist } : { url: stream.url };
    } catch (error) {
      console.warn(`${channel.url}: ${error.message}; playing the playlist from the last sync`);
      return channel.playlist ? { playlist: channel.playlist } : { url: channel.url };
    }
  },
};
