// @ts-check
/// <reference path="../../types/rex-addons.d.ts" />
// Your Stremio addons' film and series catalogs in rex, as rex-stremio brings them: each film
// and episode goes to rex with its IMDb id, so Plex names it, and plays from the best stream
// your stream addons give for it at that moment.

const CINEMETA = "https://v3-cinemeta.strem.io";
/** @type {[RegExp, number][]} */
const RESOLUTIONS = [
  [/2160p|\b4k\b|\buhd\b/i, 2160],
  [/1440p/i, 1440],
  [/1080p|\bfhd\b/i, 1080],
  [/720p|\bhd\b/i, 720],
  [/576p|480p|\bsd\b/i, 480],
];

const list = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
// Addon links can carry a debrid key: logs name the host only.
const host = (url) => String(url).replace(/^(\w+:\/\/[^/?#]+).*$/, "$1");

function base(url) {
  let link = String(url ?? "").trim();
  if (link.startsWith("stremio://")) link = `https://${link.slice("stremio://".length)}`;
  return link.replace(/\/manifest\.json$/, "").replace(/\/+$/, "");
}

/** Whether an addon answers `resource` for this type and id, by its manifest. */
function serves(manifest, resource, kind, id) {
  if (!manifest || typeof id !== "string") return false;
  return list(manifest.resources).some((entry) => {
    const named = typeof entry === "string" ? { name: entry } : entry;
    if (!named || named.name !== resource) return false;
    const types = list(named.types?.length ? named.types : manifest.types);
    const prefixes = list(named.idPrefixes?.length ? named.idPrefixes : manifest.idPrefixes);
    return types.includes(kind) && (!prefixes.length || prefixes.some((prefix) => id.startsWith(prefix)));
  });
}

function catalogFilters(catalog, config) {
  const values = new Map();
  const key = catalog.type + "/" + catalog.id + " ";
  for (const line of list(config.filters)) {
    if (!line.startsWith(key)) continue;
    const eq = line.indexOf("=", key.length);
    if (eq <= key.length) throw new Error("Use type/catalog filter=value");
    const name = line.slice(key.length, eq);
    if (name === "skip") throw new Error("Use Catalog pages to control paging");
    values.set(name, line.slice(eq + 1));
  }
  return values;
}

function catalogsOf(manifest, config) {
  return list(manifest?.catalogs).filter((catalog) => {
    if (!catalog || !["movie", "series", "anime"].includes(catalog.type) || typeof catalog.id !== "string" || !catalog.id) return false;
    const filters = catalogFilters(catalog, config);
    return list(catalog.extraRequired).every(k => filters.get(k)) &&
      list(catalog.extra).every(extra => !extra?.isRequired || filters.get(extra.name));
  });
}

async function catalogPages(root, catalog, config, limit) {
  const params = catalogFilters(catalog, config);
  const paged = list(catalog.extra).some(x => x?.name === "skip") || list(catalog.extraSupported).includes("skip");
  const count = paged ? Math.min(20, Math.max(1, Math.floor(Number(config.pages) || 1))) : 1;
  const seen = new Set();
  const results = [];
  let offset = 0;
  for (let page = 0; page < count; page++) {
    if (offset) params.set("skip", String(offset));
    const extra = [...params].map(([k,v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
    const path = root + "/catalog/" + catalog.type + "/" + encodeURIComponent(catalog.id);
    const rows = (await getJson(path + (extra ? "/" + extra : "") + ".json"))?.metas;
    if (!Array.isArray(rows) || !page && !rows.length) throw new Error("Catalog returned no titles");
    const before = results.length;
    for (const meta of rows) {
      if (!meta || seen.has(meta.id)) continue;
      seen.add(meta.id);
      results.push(meta);
    }
    if (results.length === before || results.length >= limit && catalog.type === "movie") break;
    offset += rows.length;
  }
  return results;
}

// Enable these transports only with an operator-provided engine. Probing a
// stream can make the engine fetch it, even before a player asks for bytes.
function engineLink(stream, config) {
  const server = String(config.streaming_server || "").replace(/\/+$/, "");
  if (!server || !/^https?:\/\//i.test(server)) return null;
  if (typeof stream.ytId === "string" && /^[\w-]+$/.test(stream.ytId)) {
    return server + "/yt/" + stream.ytId;
  }
  if (!/^[a-f\d]{40}$/i.test(stream.infoHash ?? "")) return null;
  const idx = stream.fileIdx ?? -1;
  if (!Number.isSafeInteger(idx) || idx < -1) return null;
  const params = new URLSearchParams();
  for (const value of list(stream.sources ?? stream.announce)) params.append("tr", String(value));
  for (const value of list(stream.fileMustInclude)) params.append("f", String(value));
  const query = params.toString();
  return server + "/" + stream.infoHash.toLowerCase() + "/" + idx + (query ? "?" + query : "");
}

async function resolveStreams(streams, config) {
  const ready = [];
  const pending = [];
  for (const stream of streams) {
    if (/^https?:\/\//.test(stream.url || "")) {
      ready.push(stream);
      continue;
    }
    const url = engineLink(stream, config);
    if (url) {
      // Never forward addon-supplied proxy headers to the engine.
      ready.push({ name: stream.name, title: stream.title, url });
    } else if (config.resolver && pending.length < 20 &&
      (stream.infoHash || stream.ytId || stream.nzbUrl || stream.nzbUrls ||
        ["rarUrls","zipUrls","7zipUrls","tgzUrls","tarUrls"].some(key => stream[key]) ||
        /^(ftps?|rtmp|magnet):/i.test(stream.url || ""))) {
      // Only pass descriptors. News accounts belong to the resolver operator.
      const fields = ["name","title","url","infoHash","fileIdx","fileMustInclude","sources","announce",
        "ytId","nzbUrl","nzbUrls","rarUrls","zipUrls","7zipUrls","tgzUrls","tarUrls"];
      pending.push(Object.fromEntries(fields.filter(k => stream[k] != null).map(k => [k, stream[k]])));
    }
  }
  if (pending.length) {
    try {
      const response = await fetch(config.resolver, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ streams: pending }),
      });
      if (!response.ok) throw new Error("resolver unavailable");
      for (const result of list((await response.json()).streams).slice(0,20)) {
        if (typeof result?.url === "string" && /^https?:\/\//.test(result.url)) ready.push(result);
      }
    } catch {
      console.warn("The configured stream resolver did not answer");
    }
  }
  return ready;
}

function quality(stream) {
  const hints = stream.behaviorHints ?? {};
  const text = `${stream.name ?? ""} ${stream.title ?? ""} ${stream.description ?? ""} ${hints.filename ?? ""}`;
  const resolution = RESOLUTIONS.find(([pattern]) => pattern.test(text))?.[1] ?? 0;
  let size = Number(hints.videoSize) || null;
  if (!size) {
    const found = /(\d+(?:\.\d+)?)\s*(GB|MB)\b/i.exec(text);
    if (found) size = Number(found[1]) * (found[2].toUpperCase() === "GB" ? 2 ** 30 : 2 ** 20);
  }
  return [resolution, size > 0 ? size : null];
}

/** What names one stream across asks: its file, else its group, else its link. */
function streamKey(stream) {
  const hints = stream.behaviorHints ?? {};
  return hints.filename || hints.bingeGroup || stream.url;
}

const LANGUAGE_CODES = { eng: "en", deu: "de", ger: "de", jpn: "ja", spa: "es", fra: "fr", fre: "fr",
  ita: "it", por: "pt", kor: "ko", zho: "zh", chi: "zh", hin: "hi", rus: "ru", tgl: "tl" };

function audioRank(languages, configured) {
  if (!configured.length) return 0;
  const code = (value) => {
    const tag = String(value).trim().toLowerCase().split(/[-_]/)[0];
    return LANGUAGE_CODES[tag] ?? tag;
  };
  const offered = new Set(list(languages).flatMap((value) => String(value).split(/[,/]/)).map(code).filter(Boolean));
  const first = configured.findIndex((value) => offered.has(code(value)));
  return first >= 0 ? first : offered.size ? configured.length + 1 : configured.length;
}

function streamAudio(stream) {
  return stream.behaviorHints?.audioLanguages ?? stream.audioLanguages ?? stream.behaviorHints?.audioLanguage;
}

/** The streams rex can read, best first: an http(s) link (a torrent's infoHash is no file), within
 * the limits, highest resolution first, the addons' own order breaking ties. The stream the item
 * was probed from goes first, so what plays is what rex was told about. */
function ranked(streams, config, pinned) {
  const cap = Number(config.max_resolution) || 0;
  const biggest = (Number(config.max_size_gb) || 0) * 2 ** 30;
  const preferred = list(config.audio_languages);
  return streams
    .map((stream, at) => ({ stream, at, quality: quality(stream) }))
    .filter(({ stream, quality: [resolution, size] }) =>
      typeof stream.url === "string" && /^https?:\/\//.test(stream.url) &&
      // A stream labelled above the cap never plays; an unlabelled one (0) can be measured.
      !(cap && resolution > cap) && !(biggest && size && size > biggest))
    .sort((a, b) =>
      (pinned ? Number(streamKey(a.stream) !== pinned) - Number(streamKey(b.stream) !== pinned) : 0) ||
      audioRank(streamAudio(a.stream), preferred) - audioRank(streamAudio(b.stream), preferred) ||
      b.quality[0] - a.quality[0] || a.at - b.at)
    .map(({ stream }) => stream);
}

// Stream Server downloads the entire archive on create. Try these only after
// direct playback and any external resolver, and only for selected origins.
async function openArchive(streams, config, id, pinned) {
  const server = String(config.archive_server || config.streaming_server || "").replace(/\/+$/, "");
  const allowed = list(config.archive_origins).map(s => String(s).replace(/\/+$/, ""));
  if (!/^https?:\/\//i.test(server) || !allowed.length) return null;
  for (const stream of streams) {
    const format = ["zip","rar","7zip","tar","tgz"].find(f => Array.isArray(stream[f + "Urls"]));
    if (!format) continue;
    const [resolution, size] = quality(stream);
    if ((Number(config.max_resolution) && resolution > Number(config.max_resolution)) ||
        (Number(config.max_size_gb) && size > Number(config.max_size_gb) * 2 ** 30)) continue;
    const entries = stream[format + "Urls"];
    if (entries.length !== 1) continue;
    const raw = Array.isArray(entries[0]) ? entries[0][0] : entries[0];
    if (typeof raw !== "string") continue;
    let source;
    try { source = new URL(raw); } catch { continue; }
    if (!["http:","https:"].includes(source.protocol) || source.username || source.password ||
        !allowed.includes(source.origin)) continue;
    const body = { urls: [source.href] };
    if (stream.fileIdx != null) {
      if (!Number.isSafeInteger(stream.fileIdx) || stream.fileIdx < 0) continue;
      body.fileIdx = stream.fileIdx;
    }
    if (Array.isArray(stream.fileMustInclude)) body.fileMustInclude = stream.fileMustInclude;
    const base = server + "/" + format;
    const create = base + "/create";
    const key = hash("sha256", base + JSON.stringify(body));
    const saved = storage.get("archive:" + id);
    const link = token => base + "/stream?key=" + encodeURIComponent(token);
    const play = async token => {
      // Never forward the source's cookies or request headers to the engine.
      const candidate = { name:stream.name, title:stream.title, url:link(token), behaviorHints:{filename:key} };
      const result = await playableStreams([candidate], config, pinned);
      return result ? { key, answer:result.answer } : null;
    };
    if (saved?.key === key) {
      const previous = await play(saved.token);
      if (previous) return previous;
    }
    try {
      const response = await fetch(create, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body) });
      if (!response.ok) return null;
      const token = (await response.json()).key;
      if (typeof token !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(token)) return null;
      storage.set("archive:" + id, {key,token});
      return await play(token);
    } catch { return null; }
  }
  return null;
}

/** How many streams "Check video resolution" probes at most, and how many that fit it compares. */
const MEASURE_MOST = 8;
const MEASURE_FITTING = 3;

async function playableStreams(streams, config, pinned) {
  const measured = [];
  let tried = 0;
  const preferred = list(config.audio_languages);
  const cap = Number(config.max_resolution) || 0;
  for (const stream of ranked(streams, config, pinned)) {
    const headers = requestHeaders(stream);
    const opened = await opens(stream.url, headers);
    if (!opened) continue;
    const { url, playlist } = opened;
    if (config.relay_recovery && !playlist && !Object.keys(headers).length) headers["User-Agent"] = "rex-addons";
    const key = streamKey(stream);
    const answer = Object.keys(headers).length ? { url, headers } : { url };
    if (key === pinned || !config.measure_streams) return { key, answer };
    let resolution = quality(stream)[0];
    let audio = streamAudio(stream);
    try {
      const { streams: tracks } = await ffprobe(url, { headers });
      const video = list(tracks).filter((track) => track.codec_type === "video" && !track.disposition?.attached_pic);
      if (video.length) resolution = Math.max(...video.map((track) => Number(track.height) || 0));
      const languages = list(tracks).filter((track) => track.codec_type === "audio")
        .map((track) => track.tags?.language).filter((tag) => tag && tag !== "und");
      if (languages.length) audio = languages;
    } catch (error) {
      console.warn(`${host(url)}: stream measurement failed`);
    }
    tried += 1;
    // A measured stream above the cap is left out, and measuring goes on until enough fit.
    if (!cap || resolution <= cap) measured.push({ key, answer, resolution, language: audioRank(audio, preferred) });
    if (measured.length >= MEASURE_FITTING || tried >= MEASURE_MOST) break;
  }
  return measured.sort((a, b) => a.language - b.language || b.resolution - a.resolution)[0];
}

/** The headers a link must be asked with (Stremio's proxyHeaders); without its Referer a host can refuse. */
function requestHeaders(stream) {
  const headers = stream.behaviorHints?.proxyHeaders?.request;
  if (!headers || typeof headers !== "object") return {};
  return Object.fromEntries(Object.entries(headers)
    .filter(([name, value]) => ["string", "number"].includes(typeof value) &&
      !["accept-encoding", "range", "host", "connection", "content-length"].includes(name.toLowerCase()))
    .map(([name, value]) => [name, String(value)]));
}

/** The link a stream ends at when it opens as a video rex can seek in; null otherwise (an expired
 * link, a web page an addon lists as a stream, a file that ignores Range, a tiny error body). */
async function opens(url, headers) {
  try {
    const response = await fetch(url, { headers: { ...headers, Range: "bytes=0-0" } });
    const type = (response.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type === "text/html") return console.log(`${host(url)}: a web page, not a video`), null;
    const playlist = type.includes("mpegurl") || /\.m3u8$/i.test(response.url.split(/[?#]/)[0]);
    if (response.status === 200 && !playlist && Number(response.headers["content-length"] ?? 0) > 1) {
      return console.log(`${host(url)}: answers no Range, so it cannot be seeked`), null;
    }
    const total = /\/(\d+)$/.exec(response.headers["content-range"] ?? "");
    if (total && Number(total[1]) < 2 ** 20 && !playlist) return console.log(`${host(url)}: ${total[1]} bytes, not a video`), null;
    return response.status === 200 || response.status === 206 ? { url: response.url, playlist } : null;
  } catch (error) {
    console.log(`${host(url)}: ${error.message}`);
    return null;
  }
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${host(url)} answered ${response.status}`);
  return response.json();
}

/** Every stream the addons that serve this item give, each asked by the id it serves. */
async function streamsFor(info, config) {
  const manifests = storage.get("manifests") ?? {};
  const found = [];
  for (const root of list(config.addons).map(base)) {
    const kinds = info.kind === "anime" ? ["anime", "series"] : [info.kind];
    const resources = kinds.flatMap((kind) => [info.sid, ...list(info.also)].map((id) => ({ kind, id })));
    for (const { kind, id } of resources) {
      if (!serves(manifests[root], "stream", kind, id)) continue;
      try {
        const answer = await getJson(`${root}/stream/${kind}/${encodeURIComponent(id)}.json`);
        const streams = list(answer?.streams).filter((stream) => stream && typeof stream === "object");
        if (!streams.length) continue;
        found.push(...streams);
        break;
      } catch (error) {
        console.warn(`${id}: ${error.message}`);
      }
    }
  }
  return found;
}

function prune(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value;
  const kept = Object.entries(value)
    .map(([key, inner]) => [key, prune(inner)])
    .filter(([, inner]) => inner != null && inner !== "" && !(typeof inner === "object" && !Object.keys(inner).length));
  return Object.fromEntries(kept);
}

const released = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value ?? "")) ? String(value).slice(0, 10) : undefined);

/** @type {Addon} */
export default {
  async items(ctx) {
    const config = ctx.config;
    const limit = Math.max(1, Math.floor(Number(config.limit) || 50));
    const wanted = list(config.catalogs).map((entry) => entry.trim()).filter(Boolean);
    const manifests = {};
    for (const root of list(config.addons).map(base)) {
      if (!/^https?:\/\//.test(root)) throw new Error(`${root}: not an http(s) link`);
      // A catalog that cannot be read fails the sync, so rex keeps what it has rather than losing it.
      manifests[root] = await getJson(`${root}/manifest.json`);
    }
    storage.set("manifests", manifests);

    const items = [];
    const info = {};
    for (const [root, manifest] of Object.entries(manifests)) {
      for (const catalog of catalogsOf(manifest, config)) {
        if (wanted.length && !wanted.includes(`${catalog.type}/${catalog.id}`)) continue;
        const name = slug(`${manifest.id ?? manifest.name}-${catalog.type}-${catalog.id}`);
        const metas = await catalogPages(root, catalog, config, limit);
        let taken = 0;
        // Specials (season 0) wait until every series' regular episodes are taken, so they only
        // use what the limit leaves, and the regular episodes a limit kept before stay.
        const specials = [];
        const addEpisode = ({ video, season, episode, series }) => {
          const { own, imdb, ids, native, kind, full, meta, show } = series;
          const id = `st-${name}-${imdb || hash("sha256", own)}-${season}-${episode}`;
          // Two entries naming one episode (Kitsu lists each season of a show as an entry with
          // the show's IMDb id): the first keeps it, and nothing replaces where it plays from.
          if (Object.hasOwn(info, id)) return;
          const nativeId = typeof video.id === "string" ? video.id : undefined;
          const alias = own && own !== imdb ? `${own}:${season}:${episode}` : undefined;
          const imdbId = imdb ? `${imdb}:${season}:${episode}` : undefined;
          const sid = (native && nativeId) || imdbId || nativeId || alias;
          const also = [...new Set([imdbId, nativeId, alias].filter((value) => value && value !== sid))];
          info[id] = prune({ kind, sid, also });
          items.push(prune({
            id, path: `stremio/${name}/${id}.mkv`, kind: "episode", season, episode, ids,
            tmdb_episode: /^[1-9]\d*$/.test(video.tmdb_episode ?? "") ? Number(video.tmdb_episode) : undefined,
            name: full?.name || meta.name || imdb || own, release: `stremio:${imdb || own}`,
            display: {
              title: video.name || video.title, summary: video.overview || video.description, thumb: video.thumbnail,
              date: released(video.released || video.firstAired),
              show: { ...show, title: full?.name || meta.name },
            },
          }));
          taken += 1;
        };
        for (const meta of metas) {
          if (taken >= limit || !meta || typeof meta !== "object") continue;
          const own = typeof meta.id === "string" ? meta.id : "";
          const imdb = /^tt\d+$/.test(meta.imdb_id ?? "") ? meta.imdb_id : (/(?<![A-Za-z0-9])tt\d{5,}(?!\d)/.exec(own) ?? [""])[0];
          const tmdb = /^[1-9]\d*$/.test(meta.tmdb_id ?? "") ? String(meta.tmdb_id) : /^tmdb:([1-9]\d*)$/.exec(own)?.[1];
          const ids = imdb || tmdb ? { imdb: imdb || undefined, tmdb } : undefined;
          const year = /^\d{4}/.exec(String(meta.year ?? meta.releaseInfo ?? ""))?.[0];
          const show = { title: meta.name, summary: meta.description, poster: meta.poster, art: meta.background };
          if (catalog.type === "movie") {
            if (!imdb && !own) continue;
            const id = `st-${name}-${imdb || own.replace(/[^A-Za-z0-9_-]/g, "-")}`;
            info[id] = prune({ kind: "movie", sid: imdb || own, also: own && own !== imdb ? [own] : undefined });
            items.push(prune({
              id, path: `stremio/${name}/${id}.mkv`, kind: "movie", ids,
              name: meta.name || imdb || own, release: `stremio:${imdb || own}`,
              display: { title: meta.name, summary: meta.description, thumb: meta.poster, art: meta.background, date: released(meta.released) ?? year },
            }));
            taken += 1;
            continue;
          }
          if (!imdb && !own) continue;
          const kind = catalog.type;
          const native = own && serves(manifest, "meta", kind, own);
          const source = native ? root : Object.entries(manifests).find(([, m]) => serves(m, "meta", "series", imdb))?.[0] ?? CINEMETA;
          if (!native && !imdb) continue;
          const full = (await getJson(`${source}/meta/${native ? kind : "series"}/${encodeURIComponent(native ? own : imdb)}.json`))?.meta;
          const series = { own, imdb, ids, native, kind, full, meta, show };
          const whole = (value) => (value == null || value === "" ? NaN : Number(value));
          const episodes = list(full?.videos)
            .map((video) => {
              // An addon numbering its own entry (Kitsu: each season an entry, numbered from 1)
              // says where the episode sits in the IMDb show; with the IMDb id that is its number.
              const mapped = imdb && Number.isInteger(whole(video?.imdbSeason)) && Number.isInteger(whole(video?.imdbEpisode));
              return {
                video, series,
                season: mapped ? whole(video.imdbSeason) : whole(video?.season),
                episode: mapped ? whole(video.imdbEpisode) : whole(video?.episode ?? video?.number),
              };
            })
            .filter(({ season, episode }) => Number.isInteger(season) && season >= 0 && Number.isInteger(episode) && episode > 0)
            .sort((a, b) => a.season - b.season || a.episode - b.episode);
          for (const entry of episodes) {
            if (entry.season === 0) specials.push(entry);
            else if (taken < limit) addEpisode(entry);
          }
        }
        for (const entry of specials) {
          if (taken >= limit) break;
          addEpisode(entry);
        }
      }
    }
    storage.set("info", info);
    // A title that left its catalog no longer plays: forget the stream it was pinned to, so
    // storage doesn't grow with every title a catalog ever held.
    for (const key of storage.keys("pin:")) {
      if (!Object.hasOwn(info, key.slice("pin:".length))) storage.delete(key);
    }
    for (const key of storage.keys("archive:")) {
      if (!Object.hasOwn(info, key.slice("archive:".length))) storage.delete(key);
    }
    return items;
  },

  async open(id, ctx) {
    const info = (storage.get("info") ?? {})[id];
    if (!info) throw new Error(`${id} is not in the last sync`);
    const pinned = storage.get(`pin:${id}`);
    const streams = await streamsFor(info, ctx.config);
    const chosen = await playableStreams(await resolveStreams(streams, ctx.config), ctx.config, pinned)
      || await openArchive(streams, ctx.config, id, pinned);
    if (chosen) {
      if (pinned && chosen.key !== pinned) console.warn(`${id}: the checked stream stopped opening; playing the next one`);
      if (chosen.key !== pinned) storage.set(`pin:${id}`, chosen.key);
      return chosen.answer;
    }
    throw new Error(`${id}: no stream addon has a stream that opens`);
  },
};
