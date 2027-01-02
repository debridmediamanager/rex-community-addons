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

// The guide, or why it can't be read.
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

function manifestRoot(link) {
  const url = webLink(link.trim().replace(/^stremio:\/\//i, "https://"));
  if (!url || /[?#]/.test(url)) throw new Error("Use a configured Stremio manifest URL");
  return url.replace(/\/+$/, "").replace(/\/manifest\.json$/, "");
}

async function stremioJson(url, allowMissing = false) {
  const response = await fetch(url);
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function inGroup(channel, group) {
  return !group || channel.group?.toLowerCase() === group ||
    (Array.isArray(channel.tags) && channel.tags.some((tag) => tag.toLowerCase() === group));
}

// A picture a Stremio catalog gives: an absolute link, or one from its server's root. A relative
// path is dropped, as it would resolve against the configured manifest link and its token.
function pictureLink(value, origin) {
  if (typeof value !== "string" || !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(value)) return undefined;
  return webLink(value, `${origin}/`);
}

async function stremioChannels(link, limit, chosen, group, search) {
  const root = manifestRoot(link);
  const origin = new URL(root).origin;
  const manifest = await stremioJson(`${root}/manifest.json`);
  const guideDay = new Date().toISOString().slice(0, 10);
  const channels = new Map();
  const searchTerm = search?.toLowerCase();
  const supportedExtras = new Set(searchTerm ? ["date", "search"] : ["date"]);
  const catalogs = (manifest.catalogs ?? []).filter((catalog) => catalog.type === "tv" && catalog.id &&
    !(catalog.extra ?? []).some((extra) => extra.isRequired && !supportedExtras.has(extra.name)));
  const wanted = chosen.length ? catalogs.filter((catalog) => chosen.includes(catalog.id)) :
    [catalogs.find((catalog) => catalog.id === "all") ?? catalogs[0]].filter(Boolean);
  if (!wanted.length) throw new Error("This manifest has no matching TV catalog");
  for (const catalog of wanted) {
    const extras = catalog.extra ?? [];
    const epg = extras.some((extra) => extra.name === "date");
    const searchable = extras.some((extra) => extra.name === "search");
    const paged = extras.some((extra) => extra.name === "skip");
    const route = `${root}/catalog/tv/${encodeURIComponent(catalog.id)}`;
    const pages = new Set();
    let skip = 0;
    for (;;) {
      const args = new URLSearchParams();
      if (epg) args.set("date", guideDay);
      if (searchTerm && searchable) args.set("search", search);
      if (skip) args.set("skip", skip);
      const suffix = args.toString();
      const result = await stremioJson(`${route}${suffix ? `/${suffix}` : ""}.json`, skip > 0);
      const entries = result?.metasDetailed ?? result?.metas ?? [];
      const page = JSON.stringify(entries.map((entry) => entry.id));
      if (!entries.length || pages.has(page)) break;
      pages.add(page);
      for (const entry of entries) {
        if (!entry.id || !entry.name || !inGroup({ group: catalog.name, tags: entry.genres }, group)) continue;
        if (searchTerm && !entry.name.toLowerCase().includes(searchTerm)) continue;
        const guide = (entry.videos ?? []).flatMap((programme) => {
          const start = Math.floor(Date.parse(programme.startTime) / 1000);
          const end = Math.floor(Date.parse(programme.endTime) / 1000);
          const title = programme.title || programme.name;
          return start < end && title ? [{ start, end, title, summary: programme.overview, thumb: pictureLink(programme.thumbnail, origin) }] : [];
        });
        const older = channels.get(entry.id);
        const channel = {
          title: entry.name, guideId: entry.epgChannelId, group: catalog.name, tags: entry.genres,
          logo: pictureLink(entry.logo || entry.poster, origin), number: String(entry.channelNumber ?? ""),
          key: `stremio:${new URL(root).hostname}:${manifest.id}:${entry.id}`, root, entry: entry.id,
          guide: guide.length ? guide : older?.guide,
        };
        if (older) channels.set(entry.id, { ...older, guide: channel.guide });
        else if (channels.size < limit) channels.set(entry.id, channel);
      }
      if (!paged || channels.size >= limit) break;
      skip += entries.length;
    }
  }
  return [...channels.values()];
}

async function channelLinks(channel) {
  if (channel.url) return [{ url: channel.url }];
  const { streams } = await stremioJson(`${channel.root}/stream/tv/${encodeURIComponent(channel.entry)}.json`);
  const links = (streams ?? []).flatMap((stream) => {
    const url = webLink(stream.url);
    const headers = stream.behaviorHints?.proxyHeaders?.request ?? {};
    // A rewritten HLS playlist hands its child links to FFmpeg without private headers.
    return url && !Object.keys(headers).length ? [{ url }] : [];
  });
  if (!links.length) {
    throw new Error((streams ?? []).some((stream) => webLink(stream.url))
      ? "its streams need request headers, which Live TV can't send" : "the Stremio addon gave no stream link");
  }
  return links;
}

function channelGroups(channels, owncast) {
  const result = new Map();
  for (const channel of channels) {
    const key = owncast ? `owncast:${channel.url}` : channel.guideId || channel.key || channel.url;
    const group = result.get(key);
    if (group) group.push(channel);
    else result.set(key, [channel]);
  }
  return result;
}

async function sportsGuide(config, warnings) {
  const schedule = new Map();
  if (!config.sports_key || !config.sports_channels?.length) return schedule;
  const names = new Map();
  for (const entry of config.sports_channels) {
    const [external, local] = entry.split("|").map((part) => part.trim().toLowerCase());
    if (!external || !local) throw new Error("Each sports channel match needs its broadcaster and Rex channel separated by |");
    names.set(external, local);
  }
  const follows = (config.sports_follows ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean);
  const base = `https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(config.sports_key)}`;
  const eventNames = new Map();
  for (let day = 0; day < 3; day += 1) {
    const date = new Date(Date.now() + day * 86400000).toISOString().slice(0, 10);
    try {
      const { tvevents } = await stremioJson(`${base}/eventstv.php?d=${date}`);
      for (const row of tvevents ?? []) {
        const key = names.get(String(row.idChannel)) ?? names.get(row.strChannel?.toLowerCase());
        const title = row.strEvent;
        if (!key || !title) continue;
        if (follows.length) {
          let words = title.toLowerCase();
          if (!follows.some((follow) => words.includes(follow)) && /^\d+$/.test(row.idEvent)) {
            if (!eventNames.has(row.idEvent)) {
              const { events } = await stremioJson(`${base}/lookupevent.php?id=${row.idEvent}`);
              eventNames.set(row.idEvent, events?.[0]?.strLeague?.toLowerCase() ?? "");
            }
            words += ` ${eventNames.get(row.idEvent)}`;
          }
          if (!follows.some((follow) => words.includes(follow))) continue;
        }
        const stamp = row.strTimeStamp || `${row.dateEvent} ${row.strTime}`;
        const start = Math.floor(Date.parse(stamp.replace(" ", "T").replace(/(?<=\d\d:\d\d:\d\d)$/, "Z")) / 1000);
        if (!Number.isFinite(start) || start < Date.now() / 1000 - 7200) continue;
        if (!schedule.has(key)) schedule.set(key, []);
        const channel = schedule.get(key);
        if (!channel.some((entry) => entry.start === start)) channel.push({ start, title, categories: ["Sports", row.strSport].filter(Boolean) });
      }
    } catch (error) {
      warnings.push(`TheSportsDB guide for ${date}: ${error.message}`);
    }
  }
  for (const entries of schedule.values()) {
    entries.sort((a, b) => a.start - b.start);
    for (const [index, entry] of entries.entries()) entry.end = Math.min(entry.start + 7200, entries[index + 1]?.start ?? Infinity);
  }
  return schedule;
}

// Direct streams may never finish sending their bodies. Hand those links to ffprobe.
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

// Where a channel plays from, read again at each sync so a stream that is gone leaves the lineup.
async function streamOf(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the stream answered HTTP ${response.status}`);
  if (!isPlaylist(response, url)) return { url };
  const text = await response.text();
  if (!/^\uFEFF?\s*#EXTM3U/.test(text)) throw new Error("the stream is not an HLS playlist");
  const resolved = response.url || url;
  // ABC's Akamai path tokens work when the player follows the upstream redirect, but the
  // isolated variant has no playable video. Keep that master and still cut self-contained links.
  if (new URL(resolved).origin !== new URL(url).origin && /^\s*hdntl=/m.test(text)) return { url };
  const playlist = bestVariant(text, resolved);
  return playlist ? { url, playlist } : { url };
}

const source = (stream) => (stream.playlist ? { playlist: stream.playlist } : stream.url);
const same = (a, b) => a?.url === b.url && a?.playlist === b.playlist;
// Stored channels: raised when what a probe is made of changes, so each channel is probed again.
const PLAYBACK = "playback:2";
const GUIDE = "guide";
// The channels each playlist or Stremio manifest listed at the last sync that read it.
const SOURCES = "sources";

// A source as warnings name it: which setting, and its server, never the rest of a secret link.
function hostOf(url) {
  try {
    return new URL(url.replace(/^stremio:\/\//i, "https://")).host;
  } catch {
    return "an invalid link";
  }
}

function sourceName(url, config) {
  if (url === config.playlist) return `M3U playlist (${hostOf(url)})`;
  return `Additional M3U playlist ${(config.playlists ?? []).indexOf(url) + 1} (${hostOf(url)})`;
}
const KEPT_AHEAD = 2 * 24 * 60 * 60;

function keptGuide(cache, key, channelIds) {
  const channels = cache?.[key] ?? (cache?.link === key ? cache.channels : undefined);
  const now = Date.now() / 1000;
  const guides = new Map();
  for (const [id, programmes] of Object.entries(channels ?? {})) {
    const upcoming = channelIds.has(id) ? programmes.filter((programme) => programme.end > now) : [];
    if (upcoming.length) guides.set(id, upcoming);
  }
  return guides;
}

function keepGuide(guides, ids) {
  const now = Date.now() / 1000;
  const channels = Object.create(null);
  for (const id of ids) {
    const programmes = (guides.get(id) ?? []).filter((programme) => programme.end > now && programme.start < now + KEPT_AHEAD);
    if (programmes.length) channels[id] = programmes;
  }
  return channels;
}

function nothingPlayable(reasons, hasManifests) {
  const shown = reasons.slice(0, 3).join("; ");
  const more = reasons.length > 3 ? ` (and ${reasons.length - 3} more)` : "";
  const sources = hasManifests ? "sources" : "M3U playlist";
  return new Error(`No playable live HLS channels were found in the selected ${sources}${shown ? `: ${shown}${more}` : ""}`);
}

export default {
  async items({ config, last_sync }) {
    const limit = config.count;
    const first = config.first_number;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Maximum channels must be between 1 and 100");
    if (!Number.isInteger(first) || first < 1 || first > 99999) throw new Error("First channel number must be between 1 and 99999");
    const owncast = config.source === "owncast";
    const playlists = owncast ? [OWNCAST] : [config.playlist, ...(config.playlists ?? [])].filter(Boolean);
    const manifests = owncast ? [] : config.live_addons ?? [];
    if (!playlists.length && !manifests.length) throw new Error("Set an M3U playlist or Stremio Live TV manifest URL first");
    const group = config.group?.trim().toLowerCase();
    const search = config.live_search?.trim();
    const warnings = [];
    const channels = [];
    // Each source's listed channels from the last sync, by source: one that fails keeps them, so
    // a playlist down for a moment doesn't take its channels out of Live TV.
    const keptSources = storage.get(SOURCES) ?? {};
    const loaded = new Set();
    let sourceFailed = false;
    const sources = [
      ...[...new Set(playlists)].map((url) => ({ url, name: owncast ? "Owncast Directory" : sourceName(url, config) })),
      ...[...new Set(manifests)].map((url, at) => ({ url, name: `Stremio Live TV manifest ${at + 1} (${hostOf(url)})`, stremio: true })),
    ];
    for (const { url, name, stremio } of sources) {
      const key = hash("sha256", url);
      try {
        const found = stremio ? await stremioChannels(url, limit, config.live_catalogs ?? [], group, search)
          : await getText(url, name).then((playlist) => m3u(playlist.text, playlist.base));
        channels.push(...found.map((channel) => ({ ...channel, source: key })));
        loaded.add(key);
      } catch (error) {
        const kept = owncast ? [] : keptSources[key] ?? [];
        const why = stremio ? `${name}: ${error.message}` : error.message;
        sourceFailed = true;
        warnings.push(kept.length ? `${why}; its ${kept.length} channels from the last sync are kept` : why);
        channels.push(...kept.map((channel) => ({ ...channel, source: key })));
      }
    }
    const selected = channels.filter((channel) => inGroup(channel, group));
    const guides = new Map();
    const ids = new Set(selected.map((channel) => channel.guideId).filter(Boolean));
    const previousGuides = storage.get(GUIDE);
    const guideSources = new Map();
    let guideFailed = false;
    for (const url of owncast ? [] : new Set([config.guide, ...(config.guides ?? [])].filter(Boolean))) {
      const key = hash("sha256", url);
      let programmes;
      try {
        programmes = await readGuide(url, ids);
      } catch (error) {
        guideFailed = true;
        programmes = keptGuide(previousGuides, key, ids);
        warnings.push(`XMLTV guide: ${error.message}; ${programmes.size ? "the channels keep the programmes it had at the last sync" : "the channels are synced without a guide from this URL"}`);
      }
      guideSources.set(key, programmes);
      for (const [id, guide] of programmes) if (!guides.has(id)) guides.set(id, guide);
    }
    const sports = await sportsGuide(config, warnings);
    const prior = storage.get(PLAYBACK);
    const assigned = storage.get(`numbers:${first}`) ?? {};
    const groups = channelGroups(selected, owncast);
    const numbers = new Set([...groups.values()].map(([channel]) => channel.number).filter((number) => channelNumber.test(number ?? "")));
    const used = new Set(Object.values(assigned));
    const current = {};
    const items = [];
    const listedGuideIds = new Set();
    const reasons = [];
    const listedGroups = [];
    let next = first;
    const slot = 6 * 60 * 60;
    const now = Math.floor(Date.now() / 1000 / slot) * slot;
    for (const [key, variants] of groups) {
      const [channel] = variants;
      const { title, guideId } = channel;
      const id = hash("sha256", key);
      const previous = prior?.current?.[id] ?? prior?.previous?.[id];
      const failures = [];
      let playable;
      for (const variant of variants) {
        try {
          for (const link of await channelLinks(variant)) {
            try {
              const stream = await streamOf(link.url);
              let probe;
              try {
                probe = same(previous, stream) ? previous.probe : await ffprobe(source(stream));
              } catch (error) {
                if (/not available/.test(error.message)) throw error;
                failures.push(`${title}: the stream could not be checked: ${error.message}`);
                continue;
              }
              if (probe.format?.format_name !== "hls" || Number(probe.format.duration) > 0) {
                failures.push(`${title}: expected a live HLS stream`);
                continue;
              }
              playable = { ...stream, probe };
              break;
            } catch (error) {
              if (/not available/.test(error.message)) throw error;
              failures.push(`${title}: ${error.message}`);
            }
          }
        } catch (error) {
          if (/not available/.test(error.message)) throw new Error(`Channels can't be checked: ${error.message}`);
          failures.push(`${title}: ${error.message}`);
        }
        if (playable) break;
      }
      // A backup that played makes the failures before it nothing to report.
      if (!playable) {
        reasons.push(...failures);
        continue;
      }
      listedGroups.push(variants);
      let number = channel.number;
      if (!channelNumber.test(number ?? "") || items.some((item) => item.channel.number === number)) {
        number = assigned[id];
        if (!number || numbers.has(number)) {
          while (numbers.has(String(next)) || used.has(String(next))) next += 1;
          number = assigned[id] = String(next++);
          used.add(number);
        }
      }
      current[id] = { ...playable, variants: variants.map(({ url, root, entry }) => ({ url, root, entry })) };
      let programme = owncast ? [0, 1, 2, 3].map((step) => ({
        start: now + step * slot, end: now + (step + 1) * slot, title,
      })) : guides.get(guideId) ?? variants.find((variant) => variant.guide?.length)?.guide;
      const fixtures = [number, guideId, title].map((value) => sports.get(value?.toLowerCase())).find(Boolean);
      if (fixtures) {
        const listings = programme ?? [];
        programme = [...listings, ...fixtures.filter((event) => !listings.some((show) => show.start < event.end && event.start < show.end))]
          .sort((a, b) => a.start - b.start);
      }
      items.push({
        id, path: `iptv/${id}.m3u8`, name: title, display: { title, thumb: channel.logo }, media_info: playable.probe,
        channel: { number, title, guide: programme },
      });
      if (guideId) listedGuideIds.add(guideId);
      if (items.length === limit) break;
    }
    if (!items.length) throw nothingPlayable([...reasons, ...warnings], manifests.length > 0);
    warnings.push(...reasons);
    storage.set(`numbers:${first}`, assigned);
    storage.set(PLAYBACK, { since: last_sync, current, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    storage.delete("playback");
    if (!owncast) {
      const now = Date.now() / 1000;
      const listed = {};
      for (const variant of listedGroups.flat()) {
        const { source, ...channel } = variant;
        if (channel.guide) channel.guide = channel.guide.filter((programme) => programme.end > now);
        (listed[source] ??= []).push(channel);
      }
      // A source that loaded keeps what it listed now; one that failed, what it had before.
      const keep = {};
      for (const { url } of sources) {
        const key = hash("sha256", url);
        const channels = loaded.has(key) ? listed[key] : keptSources[key];
        if (channels?.length) keep[key] = channels;
      }
      if (Object.keys(keep).length) storage.set(SOURCES, keep);
      else storage.delete(SOURCES);
    }
    if (guideSources.size) {
      storage.set(GUIDE, Object.fromEntries([...guideSources].map(([key, guides]) => [key, keepGuide(guides, listedGuideIds)])));
    } else {
      storage.delete(GUIDE);
    }
    return guideFailed || sourceFailed ? { items, warnings, sync_again_in: 3600 } : { items, warnings };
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
    for (const variant of channel.variants ?? [{ url: channel.url }]) {
      try {
        for (const link of await channelLinks(variant)) {
          try {
            const stream = await streamOf(link.url);
            return stream.playlist ? { playlist: stream.playlist } : { url: stream.url };
          } catch (error) {
            console.warn(`IPTV stream: ${error.message}`);
          }
        }
      } catch (error) {
        console.warn(`IPTV source: ${error.message}`);
      }
    }
    return channel.playlist ? { playlist: channel.playlist } : { url: channel.url };
  },
};
