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

function guideByChannel(text, channelIds, base) {
  if (!/<tv(?:\s[^>]*)?>[\s\S]*<\/tv>\s*$/.test(text)) throw new Error("Expected a complete XMLTV guide in XML format");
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
    const guide = !owncast && config.guide ? await getText(config.guide, "XMLTV guide") : undefined;
    const guides = guide ? guideByChannel(guide.text, new Set(channels.map((channel) => channel.guideId).filter(Boolean)), guide.base) : new Map();
    const prior = storage.get("playback");
    const assigned = storage.get(`numbers:${first}`) ?? {};
    const numbers = new Set(channels.map((channel) => channel.number).filter((number) => channelNumber.test(number ?? "")));
    const used = new Set(Object.values(assigned));
    const seen = new Set();
    const current = {};
    const items = [];
    const warnings = [];
    let next = first;
    const slot = 6 * 60 * 60;
    const now = Math.floor(Date.now() / 1000 / slot) * slot;
    for (const channel of channels) {
      const { title, guideId, url } = channel;
      const id = hash("sha256", owncast ? `owncast:${url}` : guideId || url);
      if (seen.has(id)) continue;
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
      if (probe.format?.format_name !== "hls" || Number(probe.format.duration) > 0) {
        warnings.push(`${title}: expected a live HLS stream`);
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
      current[id] = { url, probe };
      const programme = owncast ? [0, 1, 2, 3].map((step) => ({
        start: now + step * slot, end: now + (step + 1) * slot, title,
      })) : guides.get(guideId);
      items.push({
        id, path: `iptv/${id}.m3u8`, name: title, display: { title, thumb: channel.logo }, media_info: probe,
        channel: { number, title, guide: programme },
      });
      if (items.length === limit) break;
    }
    if (!items.length) throw new Error("No playable live HLS channels were found in the selected M3U playlist");
    storage.set(`numbers:${first}`, assigned);
    storage.set("playback", { since: last_sync, current, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    return { items, warnings };
  },

  open(id) {
    const playback = storage.get("playback");
    const channel = playback?.current[id] ?? playback?.previous?.[id];
    if (!channel) throw new Error("This channel is no longer in the playlist");
    return { url: channel.url };
  },
};
