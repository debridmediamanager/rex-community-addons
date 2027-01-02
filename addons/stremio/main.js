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
  // The page an addon is set up on is what a browser's address bar gives: its manifest sits beside it.
  return link.replace(/\/(manifest\.json|configure)\/?$/, "").replace(/\/+$/, "");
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
  // AIOMetadata and AIOStreams hide a catalog from Stremio's home by requiring a genre and
  // offering "None", which asks for the whole catalog.
  const genre = list(catalog.extra).find((extra) => extra?.name === "genre" && extra.isRequired);
  if (genre && !values.get("genre") && list(genre.options).includes("None")) values.set("genre", "None");
  return values;
}

/** What rex can hold of an entry typed `type`: null for a channel, a person, a collection. */
function kindOf(type) {
  if (type === "anime.movie") return "movie";
  if (type === "anime.series") return "series";
  return ["movie", "series", "anime"].includes(type) ? type : null;
}

/** Stremio types that never hold films or shows. Any other unknown type is a name the person
 * gave the catalog (AIOMetadata's display type, AIOStreams' type override): its entries say what they are. */
const OTHER_TYPES = ["tv", "channel", "channels", "events", "collection", "person", "music", "radio", "podcast"];

/** An addon's error shown as a title: AIOMetadata's "aiom.error.…", AIOStreams' "aiostreamserror.…". */
const isErrorMeta = (meta) => /^(aiom\.error|aiostreamserror)\./.test(meta?.id ?? "");

function catalogsOf(manifest, config) {
  return list(manifest?.catalogs).filter((catalog) => {
    if (!catalog || typeof catalog.type !== "string" || !catalog.type || typeof catalog.id !== "string" || !catalog.id) return false;
    // "TV" is a name for shows; "tv" is live channels, unless AIOMetadata's suffix says it was renamed.
    if (OTHER_TYPES.includes(catalog.type) && !/_(movie|series|anime|all)$/.test(catalog.id)) return false;
    const filters = catalogFilters(catalog, config);
    return list(catalog.extraRequired).every(k => filters.get(k)) &&
      list(catalog.extra).every(extra => !extra?.isRequired || filters.get(extra.name));
  });
}

async function catalogPages(root, catalog, config, limit, budget) {
  const params = catalogFilters(catalog, config);
  const paged = list(catalog.extra).some(x => x?.name === "skip") || list(catalog.extraSupported).includes("skip");
  const count = paged ? Math.min(20, Math.max(1, Math.floor(Number(config.pages) || 1))) : 1;
  const seen = new Set();
  const results = [];
  let offset = 0;
  for (let page = 0; page < count; page++) {
    if (offset) params.set("skip", String(offset));
    const extra = [...params].map(([k,v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
    const path = root + "/catalog/" + encodeURIComponent(catalog.type) + "/" + encodeURIComponent(catalog.id);
    const rows = (await getJson(path + (extra ? "/" + extra : "") + ".json", budget))?.metas;
    if (!Array.isArray(rows)) throw new Error(`Catalog returned no list: ${catalog.type}/${catalog.id}`);
    const failed = rows.find(isErrorMeta);
    if (failed && rows.every(isErrorMeta)) {
      throw new Error(`${catalog.type}/${catalog.id}: ${String(failed.description || failed.name || "the addon reports an error").replace(/https?:\/\/\S+/g, "").slice(0, 200)}`);
    }
    const before = results.length;
    for (const meta of rows) {
      if (!meta || isErrorMeta(meta) || seen.has(meta.id)) continue;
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

/** How long one call waits, in all, for addons that limit requests: `open()` may take 90 s and
 * still has to open what it finds. */
const LIMITED_MOST_MS = 45_000;

/** What an addon says in place of streams, null when it gives any: AIOStreams answers a refusal
 * with 200 and one entry that only links to a page, "[❌] AIOStreams", "Rate Limit Exceeded". */
function refusal(answer) {
  const streams = list(answer?.streams).filter((stream) => stream && typeof stream === "object");
  const isNotice = (stream) => !stream.url && (stream.streamData?.type === "error" || /^\[❌\]/.test(stream.name ?? ""));
  if (!streams.length || !streams.every(isNotice)) return null;
  const [said] = streams;
  return String(said.description || said.title || "an error").replace(/https?:\/\/\S+/g, "").slice(0, 200);
}

/** An addon's answer, asked again when it limits requests (429, or `Retry-After` on a refusal),
 * after the wait it names and until `budget.ms` is spent. */
async function getJson(url, budget = { ms: 0 }) {
  for (;;) {
    const response = await fetch(url);
    const wait = response.headers?.["retry-after"];
    let limited = response.status === 429;
    if (!limited) {
      if (!response.ok) throw new Error(`${host(url)} answered ${response.status}`);
      const answer = await response.json();
      limited = wait != null && refusal(answer) != null;
      if (!limited) return answer;
    }
    // A little past the second it names, so the addon's own clock has moved on too.
    const ms = Math.max(1, Number(wait) || 5) * 1000 + 250;
    if (ms > budget.ms) throw new Error(`${host(url)} limits how often it can be asked`);
    budget.ms -= ms;
    await sleep(ms);
  }
}

/** Every stream the addons that serve this item give, each asked by the id it serves; why an
 * addon gave none goes to `reasons`. */
async function streamsFor(info, config, reasons) {
  const manifests = storage.get("manifests") ?? {};
  const budget = { ms: LIMITED_MOST_MS };
  const found = [];
  for (const root of list(config.addons).map(base)) {
    const kinds = info.kind === "anime" ? ["anime", "series"] : [info.kind];
    const resources = kinds.flatMap((kind) => [info.sid, ...list(info.also)].map((id) => ({ kind, id })));
    for (const { kind, id } of resources) {
      if (!serves(manifests[root], "stream", kind, id)) continue;
      try {
        const answer = await getJson(`${root}/stream/${kind}/${encodeURIComponent(id)}.json`, budget);
        const said = refusal(answer);
        if (said) {
          reasons.add(`${host(root)}: ${said}`);
          continue;
        }
        const streams = list(answer?.streams).filter((stream) => stream && typeof stream === "object");
        if (!streams.length) continue;
        found.push(...streams);
        break;
      } catch (error) {
        console.warn(`${id}: ${error.message}`);
        reasons.add(error.message);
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

// Subtitles from Stremio subtitle addons, for any title rex asks about (its own or another
// source's). Off until the person turns it on; rex gives `subtitles()` 8 s in all.
const SUBTITLE_BUDGET_MS = 5000;
const SUBTITLE_ADDONS_MOST = 6;
const SUBTITLE_KEEP_MS = 3 * 24 * 3600 * 1000;
// rex-addons answers a search from its copy for 12 hours: ids that young are never dropped for room.
const SUBTITLE_SEARCH_MS = 13 * 3600 * 1000;
const SUBTITLE_KEEP_MOST = 2000;
const SUBTITLE_EXTRAS = { videoHash: "hash", videoSize: "size", filename: "filename" };
const SUBTITLE_FORMATS = ["srt", "ass", "ssa", "vtt", "sub"];
// ISO 639-2 codes (bibliographic, terminology and OpenSubtitles' own) and English names that
// Stremio subtitle addons send, as the codes rex reads.
const SUBTITLE_LANGUAGES = {
  eng: "en", english: "en", spa: "es", spn: "es", spanish: "es", spl: "es-419", ea: "es-419",
  fre: "fr", fra: "fr", french: "fr", ger: "de", deu: "de", german: "de", ita: "it", italian: "it",
  por: "pt", portuguese: "pt", pob: "pt-BR", pb: "pt-BR", "brazilian portuguese": "pt-BR", "portuguese (brazil)": "pt-BR",
  dut: "nl", nld: "nl", dutch: "nl", pol: "pl", polish: "pl", rus: "ru", russian: "ru", ukr: "uk", ukrainian: "uk",
  tur: "tr", turkish: "tr", ara: "ar", arabic: "ar", heb: "he", hebrew: "he", per: "fa", fas: "fa", persian: "fa", farsi: "fa",
  hin: "hi", hindi: "hi", jpn: "ja", japanese: "ja", kor: "ko", korean: "ko", chi: "zh", zho: "zh", chinese: "zh",
  zhs: "zh-Hans", zht: "zh-Hant", ze: "zh", tha: "th", thai: "th", vie: "vi", vietnamese: "vi", ind: "id", indonesian: "id",
  may: "ms", msa: "ms", malay: "ms", tgl: "tl", fil: "tl", tagalog: "tl", filipino: "tl",
  swe: "sv", swedish: "sv", nor: "no", nob: "nb", norwegian: "no", dan: "da", danish: "da", fin: "fi", finnish: "fi",
  cze: "cs", ces: "cs", czech: "cs", slo: "sk", slk: "sk", slovak: "sk", hun: "hu", hungarian: "hu",
  rum: "ro", ron: "ro", romanian: "ro", gre: "el", ell: "el", greek: "el", bul: "bg", bulgarian: "bg",
  hrv: "hr", croatian: "hr", srp: "sr", scc: "sr", serbian: "sr", slv: "sl", slovenian: "sl",
  est: "et", estonian: "et", lav: "lv", latvian: "lv", lit: "lt", lithuanian: "lt", cat: "ca", catalan: "ca",
  baq: "eu", eus: "eu", basque: "eu", glg: "gl", galician: "gl", ice: "is", isl: "is", icelandic: "is",
  ben: "bn", bengali: "bn", tam: "ta", tamil: "ta", tel: "te", telugu: "te", mal: "ml", malayalam: "ml",
  urd: "ur", urdu: "ur", bur: "my", mya: "my", burmese: "my",
};

/** A language code as rex reads it (`en`, `pt-BR`, `zh-Hant`), from a code or English name; null otherwise. */
function subtitleLanguage(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  if (Object.hasOwn(SUBTITLE_LANGUAGES, text)) return SUBTITLE_LANGUAGES[text];
  const [primary, ...rest] = text.split(/[-_]/);
  if (!/^[a-z]{2,3}$/.test(primary ?? "")) return null;
  const mapped = SUBTITLE_LANGUAGES[primary];
  // `pob` is already regional; an explicit region beside a mapped code replaces the mapped one.
  let code = mapped && !(rest.length && mapped.includes("-")) ? mapped : mapped ? mapped.split("-")[0] : primary;
  for (const part of rest) {
    if (/^[a-z]{2}$/.test(part)) code += "-" + part.toUpperCase();
    else if (/^\d{3}$/.test(part)) code += "-" + part;
    else if (/^[a-z]{4}$/.test(part)) code += "-" + part[0].toUpperCase() + part.slice(1);
    else if (/^[a-z\d]{5,8}$/.test(part)) code += "-" + part;
    else return null;
  }
  return code;
}

/** Where a subtitle in `lang` sits among the wanted languages: 0 best; -1 not wanted. */
function languageRank(lang, wanted) {
  if (!wanted.length) return 0;
  const primary = lang.split("-")[0];
  const exact = wanted.indexOf(lang);
  if (exact >= 0) return exact * 2;
  // `pt` asked takes `pt-BR`; `pt-BR` asked takes a plain `pt` after the exact ones, never `pt-PT`.
  const near = wanted.findIndex((want) => want.split("-")[0] === primary && (!want.includes("-") || !lang.includes("-")));
  return near >= 0 ? near * 2 + 1 : -1;
}

/** Which addons and switches a subtitle id belongs to, so one found under other settings is refused. */
function subtitleFingerprint(config) {
  const roots = [...new Set(list(config.addons).map(base))].sort();
  return hash("sha256", JSON.stringify(["stremio-subtitles", roots, config.subtitle_extras === true]));
}

const DEFAULT_PORTS = { "http:": "80", "https:": "443" };
const hostPort = (url) => url.hostname.toLowerCase() + ":" + (url.port || DEFAULT_PORTS[url.protocol]);

/** The host:port pairs the person's own servers are reached at, as rex-addons grants a typed
 * `host` setting: `192.168.1.20:8096`, `http://nas.local`, or `nas.local` (ports 80 and 443). */
function privateServers(config) {
  return ["local_server", "streaming_server", "resolver", "archive_server"].flatMap((key) => {
    const text = String(config[key] ?? "").trim();
    if (!text) return [];
    const schemed = text.includes("://");
    try {
      const url = new URL(schemed ? text : "http://" + text);
      if (schemed || url.port) return [hostPort(url)];
      return [url.hostname.toLowerCase() + ":80", url.hostname.toLowerCase() + ":443"];
    } catch { return []; }
  });
}

/** A subtitle link that is safe to download: http(s), no account in it, and not on one of the
 * person's own servers unless the addon answering lives on that same server. */
function subtitleUrl(raw, config, root) {
  let url;
  try { url = new URL(String(raw)); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  let own = "";
  try { own = hostPort(new URL(root)); } catch { /* no root: nothing is its own */ }
  const at = hostPort(url);
  if (at !== own && privateServers(config).includes(at)) return null;
  return url.href;
}

/** The Stremio type and id a subtitle addon is asked by, IMDb first; null when there is neither id. */
function subtitleIds(query) {
  const tail = query.type === "episode" ? `:${query.season}:${query.episode}` : "";
  const kind = query.type === "episode" ? "series" : "movie";
  const ids = [];
  if (typeof query.imdb === "string" && /^tt\d+$/.test(query.imdb)) ids.push(query.imdb + tail);
  if (query.tmdb != null && /^[1-9]\d*$/.test(String(query.tmdb))) ids.push(`tmdb:${query.tmdb}${tail}`);
  return ids.map((id) => ({ kind, id }));
}

/** The extras an addon's subtitles resource declares, by name. Only those are sent: a file's hash
 * and name say what is on the disk. */
function declaredExtras(manifest) {
  const entry = list(manifest?.resources).find((item) => item && typeof item === "object" && item.name === "subtitles");
  const names = new Set([...list(entry?.extraSupported), ...list(entry?.extra).map((x) => (typeof x === "string" ? x : x?.name))]);
  return Object.keys(SUBTITLE_EXTRAS).filter((name) => names.has(name));
}

function subtitlePath(root, kind, id, manifest, query) {
  const extras = declaredExtras(manifest)
    .map((name) => [name, query[SUBTITLE_EXTRAS[name]]])
    .filter(([, value]) => value != null && value !== "")
    .map(([name, value]) => encodeURIComponent(name) + "=" + encodeURIComponent(String(value)));
  return `${root}/subtitles/${kind}/${encodeURIComponent(id)}${extras.length ? "/" + extras.join("&") : ""}.json`;
}

function forgetSubtitles(now) {
  const kept = storage.keys("sub:").map((key) => [key, storage.get(key)]);
  const fresh = kept.filter(([key, value]) => {
    if (value && now - value.at < SUBTITLE_KEEP_MS) return true;
    storage.delete(key);
    return false;
  });
  // Past the count, the oldest go first, but never one a cached search may still hand out.
  fresh.sort((a, b) => a[1].at - b[1].at).slice(0, Math.max(0, fresh.length - SUBTITLE_KEEP_MOST))
    .filter(([, value]) => now - value.at >= SUBTITLE_SEARCH_MS)
    .forEach(([key]) => storage.delete(key));
}

async function findSubtitles(query, config) {
  if (config.subtitles !== true) return [];
  const asks = subtitleIds(query);
  if (!asks.length) return [];
  const started = Date.now();
  const wanted = [...new Set(list(query.languages).map(subtitleLanguage).filter(Boolean))];
  const manifests = { ...(storage.get("manifests") ?? {}) };
  const fingerprint = subtitleFingerprint(config);
  // A provider can return the same URL for many cuts of a movie or episodes in
  // a pack. Keep each release's expiry independent, even without sending extras.
  const media = JSON.stringify([asks, query.hash, query.size, query.filename]);
  const found = [];
  let asked = 0;
  let answered = 0;
  let failed = 0;
  let cut = false;
  const late = () => {
    if (Date.now() - started <= SUBTITLE_BUDGET_MS) return false;
    cut = true;
    console.warn("subtitles: out of time, the remaining addons were not asked");
    return true;
  };
  // Addons whose saved manifest serves these subtitles go first; unread manifests take what is left.
  const roots = [...new Set(list(config.addons).map(base))].filter((root) => /^https?:\/\//.test(root));
  const known = (root) => manifests[root] && asks.some(({ kind, id }) => serves(manifests[root], "subtitles", kind, id));
  for (const root of [...roots.filter(known), ...roots.filter((root) => !manifests[root])]) {
    if (asked >= SUBTITLE_ADDONS_MOST) {
      console.warn(`subtitles: ${SUBTITLE_ADDONS_MOST} addons were asked, the most for one search; the rest were not`);
      break;
    }
    if (late()) break;
    try {
      if (!manifests[root]) {
        manifests[root] = await getJson(`${root}/manifest.json`);
        const saved = storage.get("manifests") ?? {};
        storage.set("manifests", { ...saved, [root]: manifests[root] });
        if (!known(root)) continue;
        if (late()) break;
      }
      const manifest = manifests[root];
      const ask = asks.find(({ kind, id }) => serves(manifest, "subtitles", kind, id));
      if (!ask) continue;
      asked += 1;
      const answer = await getJson(subtitlePath(root, ask.kind, ask.id, manifest, config.subtitle_extras === true ? query : {}));
      answered += 1;
      const provider = "Stremio · " + String(manifest?.name || manifest?.id || host(root)).slice(0, 100);
      for (const entry of list(answer?.subtitles)) {
        const lang = subtitleLanguage(entry?.lang);
        const url = lang && subtitleUrl(entry?.url, config, root);
        if (!url) continue;
        const rank = languageRank(lang, wanted);
        if (rank < 0) continue;
        // An id says nothing of the link or the addon's: both can carry account keys.
        const id = "st" + hash("sha256", JSON.stringify([fingerprint, media, root, url])).slice(0, 40);
        const ext = /\.([a-z]{3})(?:$|[?#])/i.exec(new URL(url).pathname)?.[1]?.toLowerCase();
        found.push({ rank, at: found.length, root, url, candidate: prune({
          id, lang, provider, format: ext && SUBTITLE_FORMATS.includes(ext) ? ext : undefined,
          hi: entry?.hearing_impaired === true || entry?.hi === true || undefined,
          forced: entry?.forced === true || undefined,
        }) });
      }
    } catch (error) {
      failed += 1;
      console.warn(`subtitles: ${host(root)} did not answer`);
    }
  }
  // Every addon asked failed or went unasked: say so, rather than a list rex keeps for 12 hours as empty.
  if (cut && !answered) throw new Error("No subtitle addon answered: out of time");
  if (failed && !answered) throw new Error("No subtitle addon answered");
  const now = Date.now();
  const seen = new Set();
  const result = [];
  for (const { rank, at, root, url, candidate } of found.sort((a, b) => a.rank - b.rank || a.at - b.at)) {
    if (seen.has(candidate.id) || result.length >= 200) continue;
    seen.add(candidate.id);
    storage.set("sub:" + candidate.id, { fingerprint, root, url, at: now });
    result.push(candidate);
  }
  forgetSubtitles(now);
  return result;
}

function openSubtitle(id, config) {
  const saved = typeof id === "string" && /^st[a-f\d]{40}$/.test(id) ? storage.get("sub:" + id) : undefined;
  if (config.subtitles !== true) throw new Error("Subtitles from Stremio addons are turned off");
  if (!saved || !(Date.now() - saved.at < SUBTITLE_KEEP_MS) || saved.fingerprint !== subtitleFingerprint(config)) throw new Error("Unknown subtitle ID: search again");
  const url = subtitleUrl(saved.url, config, saved.root);
  if (!url) throw new Error("Unknown subtitle ID: search again");
  return { url };
}

const released = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value ?? "")) ? String(value).slice(0, 10) : undefined);

const label = (manifest, root) => String(manifest?.name || manifest?.id || host(root)).replace(/\s+/g, " ").trim().slice(0, 60);

async function readManifest(root, budget) {
  try {
    return await getJson(`${root}/manifest.json`, budget);
  } catch (error) {
    if (!/is not in the addon's hosts/.test(error.message)) throw error;
    throw new Error(`${host(root)} is a private address: enter it under Local Stremio server address too`);
  }
}

/** Fails the sync, with what to add, for links that together can play nothing. Without it the
 * addon looks ready with no titles, or with every title held. */
function checkLinks(manifests, wanted, config) {
  const all = Object.entries(manifests);
  const gives = (name, kind) => all.some(([, manifest]) => list(manifest?.resources).some((entry) => {
    const types = list(entry?.types?.length ? entry.types : manifest.types);
    return (entry?.name ?? entry) === name && (!kind || types.includes(kind) || (kind === "anime" && types.includes("series")));
  }));
  const offered = all.flatMap(([, manifest]) => catalogsOf(manifest, config).map((catalog) => `${catalog.type}/${catalog.id}`));
  // Subtitle addons alone need neither catalogs nor streams: they serve titles other sources brought.
  if (config.subtitles === true && gives("subtitles") && !gives("stream") && !offered.length) return;
  const plays = all.some(([, manifest]) => catalogsOf(manifest, config).some(({ type }) => {
    const kind = kindOf(type);
    return kind ? gives("stream", kind) : ["movie", "series", "anime"].some((each) => gives("stream", each));
  }));
  if (!plays) {
    // What an addon answers before its configure page was saved. Beside a working setup it does no harm.
    const empty = all.find(([, manifest]) => !list(manifest?.resources).length && !list(manifest?.catalogs).length);
    if (empty) {
      throw new Error(`${label(empty[1], empty[0])} is not set up: open its configure page, save your settings there and paste the manifest link it gives you`);
    }
    const names = all.map(([root, manifest]) => label(manifest, root)).join(", ");
    throw new Error(offered.length
      ? `None of your links gives streams for what they list, only: ${names}. Add a stream addon's link too, so the titles can play`
      : `None of your links lists films or shows, only: ${names}. Add a catalog addon's link too, such as ${CINEMETA}/manifest.json`);
  }
  if (wanted.length && !wanted.some((entry) => offered.includes(entry))) {
    throw new Error(`Catalogs to take (${wanted.slice(0, 5).join(", ")}) matches none of your addons' catalogs: ${offered.slice(0, 8).join(", ")}`);
  }
}

/** Fails the sync when no addon serves streams for any title listed: a catalog with its own type
 * name only shows what it holds once it is read. */
function checkListed(manifests, info) {
  const all = Object.values(manifests);
  const titles = Object.values(info);
  if (!titles.length) return;
  const plays = titles.some(({ kind, sid, also }) => all.some((manifest) =>
    (kind === "anime" ? ["anime", "series"] : [kind]).some((each) => [sid, ...list(also)].some((id) => serves(manifest, "stream", each, id)))));
  if (plays) return;
  const names = Object.entries(manifests).map(([root, manifest]) => label(manifest, root)).join(", ");
  throw new Error(`None of your links gives streams for what they list, only: ${names}. Add a stream addon's link too, so the titles can play`);
}

/** Fails the sync when the one addon that says it gives streams answers with web pages only, as
 * AIOMetadata's "Rate Me" button does: every title would stay hidden with nothing said. */
async function checkStreams(manifests, info) {
  const streamers = Object.entries(manifests).filter(([, manifest]) =>
    list(manifest?.resources).some((entry) => (entry?.name ?? entry) === "stream"));
  // A stream addon that lists nothing itself is one; any other is asked for a few titles.
  if (streamers.length !== 1 || !list(streamers[0][1].catalogs).length) return;
  const [[root, manifest]] = streamers;
  // A title that played before had a real stream.
  if (storage.keys("pin:").length) return;
  const asks = Object.values(info).filter(({ kind, sid }) => serves(manifest, "stream", kind, sid));
  if (!asks.length) return;
  // Up to eight across the list, ending at the first with more than a page: an addon around
  // AIOMetadata gives only its page for a title that isn't out yet.
  const most = Math.min(8, asks.length);
  const sample = Array.from({ length: most }, (_, at) => asks[Math.floor((at * asks.length) / most)]);
  for (const { kind, sid } of sample) {
    let streams;
    try {
      const answer = await getJson(`${root}/stream/${kind}/${encodeURIComponent(sid)}.json`);
      if (refusal(answer)) return;
      streams = list(answer?.streams);
    } catch { return; }
    const isPage = (stream) => stream && Object.keys(stream).every((key) => ["externalUrl", "name", "title", "description", "behaviorHints"].includes(key)) && stream.externalUrl;
    if (!streams.length || !streams.every(isPage)) return;
  }
  throw new Error(`${label(manifest, root)} gives links to web pages, such as a rating page, and no video. Add a stream addon's link too, so the titles can play`);
}

/**
 * The ids of the titles rex may still have: of the last list it took, and of a later one it may
 * have taken. `listed` is what goes to it now, `before` what it had when nothing was noted yet.
 * rex took the last list when `last_sync` moved on since it was sent. The same `last_sync` says it
 * didn't, as when more than half its titles would leave, and that list is forgotten, so any number
 * of refused ones takes no more room. An update of the addon puts `last_sync` back to null: what
 * went before it may have been taken or not. An empty list changes nothing in rex.
 */
function inRex(ctx, listed, before) {
  const { rex, next, since, version } = storage.get("sent") ?? { rex: before };
  const now = ctx.last_sync ?? null, mine = ctx.addon?.version;
  const updated = now === null && (since !== null || version !== mine);
  const has = !next || (now === since && !updated) ? rex : updated ? [...new Set([...rex, ...next])] : next;
  storage.set("sent", listed.length ? { rex: has, next: listed, since: now, version: mine } : { rex: has });
  return has;
}

/** @type {Addon} */
export default {
  async items(ctx) {
    const config = ctx.config;
    const limit = Math.max(1, Math.floor(Number(config.limit) || 50));
    const wanted = list(config.catalogs).map((entry) => entry.trim()).filter(Boolean);
    const manifests = {};
    const budget = { ms: 5 * 60_000 };
    for (const root of list(config.addons).map(base)) {
      if (!/^https?:\/\//.test(root)) throw new Error(`${root}: not an http(s) link`);
      // A catalog that cannot be read fails the sync, so rex keeps what it has rather than losing it.
      manifests[root] = await readManifest(root, budget);
    }
    storage.set("manifests", manifests);
    checkLinks(manifests, wanted, config);

    const items = [];
    const info = {};
    const empty = [];
    for (const [root, manifest] of Object.entries(manifests)) {
      for (const catalog of catalogsOf(manifest, config)) {
        if (wanted.length && !wanted.includes(`${catalog.type}/${catalog.id}`)) continue;
        const name = slug(`${manifest.id ?? manifest.name}-${catalog.type}-${catalog.id}`);
        const metas = await catalogPages(root, catalog, config, limit, budget);
        // One empty list, such as a watchlist with nothing on it, must not cost the others.
        if (!metas.some((meta) => kindOf(catalog.type) ?? kindOf(meta?.type))) {
          empty.push({ name, catalog: `${catalog.type}/${catalog.id}` });
          continue;
        }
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
          const kind = kindOf(catalog.type) ?? kindOf(meta.type);
          if (!kind) continue;
          const own = typeof meta.id === "string" ? meta.id : "";
          const imdb = /^tt\d+$/.test(meta.imdb_id ?? "") ? meta.imdb_id : (/(?<![A-Za-z0-9])tt\d{5,}(?!\d)/.exec(own) ?? [""])[0];
          const tmdb = /^[1-9]\d*$/.test(meta.tmdb_id ?? "") ? String(meta.tmdb_id) : /^tmdb:([1-9]\d*)$/.exec(own)?.[1];
          const ids = imdb || tmdb ? { imdb: imdb || undefined, tmdb } : undefined;
          const year = /^\d{4}/.exec(String(meta.year ?? meta.releaseInfo ?? ""))?.[0];
          const show = { title: meta.name, summary: meta.description, poster: meta.poster, art: meta.background };
          if (kind === "movie") {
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
          const native = own && serves(manifest, "meta", kind, own);
          const source = native ? root : Object.entries(manifests).find(([, m]) => serves(m, "meta", "series", imdb))?.[0] ?? CINEMETA;
          if (!native && !imdb) continue;
          const full = (await getJson(`${source}/meta/${native ? kind : "series"}/${encodeURIComponent(native ? own : imdb)}.json`, budget))?.meta;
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
    if (empty.length) {
      const names = empty.slice(0, 8).map(({ catalog }) => catalog).join(", ");
      // Every list empty is an addon in trouble more often than a person with no titles.
      if (!items.length) throw new Error(`Catalog returned no titles: ${names}`);
      console.warn(`No films or shows in ${names}: left out`);
    }
    checkListed(manifests, info);
    await checkStreams(manifests, info);
    // rex refuses a sync that would remove most of its titles and keeps them: those it may still
    // have, and those of a list that came back empty, must still play.
    const before = storage.get("info") ?? {};
    const has = new Set(inRex(ctx, Object.keys(info), Object.keys(before)));
    for (const [id, entry] of Object.entries(before)) {
      if (Object.hasOwn(info, id)) continue;
      if (has.has(id) || empty.some(({ name }) => id.startsWith(`st-${name}-`))) info[id] = entry;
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
    const reasons = new Set();
    const streams = await streamsFor(info, ctx.config, reasons);
    const chosen = await playableStreams(await resolveStreams(streams, ctx.config), ctx.config, pinned)
      || await openArchive(streams, ctx.config, id, pinned);
    if (chosen) {
      if (pinned && chosen.key !== pinned) console.warn(`${id}: the checked stream stopped opening; playing the next one`);
      if (chosen.key !== pinned) storage.set(`pin:${id}`, chosen.key);
      return chosen.answer;
    }
    throw new Error(`${id}: no stream addon has a stream that opens${reasons.size ? ` (${[...reasons].join("; ")})` : ""}`);
  },

  async subtitles(query, ctx) {
    return findSubtitles(query, ctx.config);
  },

  subtitle(id, ctx) {
    return openSubtitle(id, ctx.config);
  },
};
