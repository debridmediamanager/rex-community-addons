const LANGUAGES = {
  en: ["EN", "english"], es: ["ES", "spanish"], de: ["DE", "german"], fr: ["FR", "french"],
  it: ["IT", "italian"], pt: ["PT", "portuguese"], "pt-br": ["BR", "brazilian_portuguese"],
  ja: ["JA", "japanese"], ko: ["KO", "korean"], zh: ["ZH", "chinese_bg_code"], ar: ["AR", "arabic"],
  fa: ["FA", "farsi_persian"], nl: ["NL", "dutch"], pl: ["PL", "polish"], sv: ["SV", "swedish"],
  ru: ["RU", "russian"], uk: ["UK", "ukrainian"], tr: ["TR", "turkish"], id: ["ID", "indonesian"],
  vi: ["VI", "vietnamese"], th: ["TH", "thai"], hi: ["HI", "hindi"], he: ["HE", "hebrew"],
  cs: ["CS", "czech"], el: ["EL", "greek"], ro: ["RO", "romanian"], hu: ["HU", "hungarian"],
  da: ["DA", "danish"], fi: ["FI", "finnish"], no: ["NO", "norwegian"], nb: ["NO", "norwegian"],
};
// ISO 639-2 codes of every language above, both forms where there are two, and `pob`.
const ALIASES = { eng: "en", spa: "es", deu: "de", ger: "de", fra: "fr", fre: "fr", por: "pt",
  pob: "pt-br", jpn: "ja", kor: "ko", zho: "zh", chi: "zh", fas: "fa", per: "fa", ara: "ar",
  pol: "pl", rus: "ru", tha: "th", vie: "vi", ind: "id", tur: "tr", ita: "it", nld: "nl", dut: "nl",
  swe: "sv", ukr: "uk", hin: "hi", heb: "he", ces: "cs", cze: "cs", ell: "el", gre: "el", ron: "ro", rum: "ro",
  hun: "hu", dan: "da", fin: "fi", nor: "no", nob: "nb" };

function languages(tags) {
  return [...new Set((tags.length ? tags : ["en"]).map((code) => {
    const tag = code.toLowerCase();
    const [primary, ...region] = tag.split("-");
    const known = [ALIASES[primary] ?? primary, ...region].join("-");
    return LANGUAGES[known] ? known : known.split("-")[0];
  }).filter((tag) => LANGUAGES[tag]))].slice(0, 3);
}

async function get(provider, url, headers = {}) {
  let response;
  try {
    response = await fetch(url, { headers });
  } catch (error) {
    throw new Error(`${provider}: ${error.message}`);
  }
  if (response.status === 401 || response.status === 403) throw new Error(`${provider} refused the API key (HTTP ${response.status}): check the ${provider} API key`);
  if (!response.ok) throw new Error(`${provider} answered HTTP ${response.status}`);
  let answer;
  try {
    answer = await response.json();
  } catch {}
  if (!answer || typeof answer !== "object") throw new Error(`${provider} returned an invalid answer`);
  return answer;
}

/** A provider's search, its error naming it whatever went wrong. */
async function named(provider, search) {
  try {
    return await search;
  } catch (error) {
    throw error.message.startsWith(provider) ? error : new Error(`${provider} returned an invalid answer`);
  }
}

const NO_KEY = "Set a SubDL or SubSource API key first";

function episodeMatch(entry, query) {
  if (query.type !== "episode") return true;
  const season = entry.season ?? entry.seasonNumber;
  const first = entry.episode_from ?? entry.episode ?? entry.episodeNumber;
  const end = entry.episode_end ?? first;
  if (season != null && Number(season) !== query.season) return false;
  return first == null || (Number(first) <= query.episode && Number(end) >= query.episode);
}

async function subdl(query, selected, key) {
  const params = new URLSearchParams({ api_key: key, type: query.type === "episode" ? "tv" : "movie",
    languages: selected.map((tag) => LANGUAGES[tag][0]).join(","), subs_per_page: 30, unpack: 1 });
  if (query.imdb) params.set("imdb_id", query.imdb);
  else if (query.tmdb) params.set("tmdb_id", query.tmdb);
  else if (query.filename) params.set("file_name", query.filename);
  else return [];
  if (query.type === "episode") {
    params.set("season_number", query.season);
    params.set("episode_number", query.episode);
  }
  const answer = await get("SubDL", `https://api.subdl.com/api/v1/subtitles?${params}`);
  if (!Array.isArray(answer.subtitles)) throw new Error("SubDL returned an invalid subtitle list");
  return answer.subtitles.flatMap((entry) => {
    if (!episodeMatch(entry, query)) return [];
    const files = Array.isArray(entry.unpack_files) && entry.unpack_files.length ? entry.unpack_files : [entry];
    return files.flatMap((file) => {
      const lang = selected.find((tag) => LANGUAGES[tag][0] === String(file.language ?? file.lang ?? entry.lang).toUpperCase());
      // SubDL can embed an API key in file URLs. The download uses the configured key in a header.
      const path = typeof file.url === "string" ? file.url.split("?")[0] : "";
      if (!lang || !episodeMatch(file, query) || !/^\/subtitle\/[a-z\d][\w.-]*(?:\/[a-z\d][\w.-]*)?$/i.test(path)) return [];
      return [{ id: `subdl:${path.slice(10)}`, lang, provider: "SubDL", release: file.release_name ?? entry.release_name,
        format: file.format, hi: Boolean(file.hi ?? entry.hi), fps: entry.fps ? Number(entry.fps) : undefined }];
    });
  });
}

async function subsource(query, selected, key) {
  if (!query.imdb) return [];
  const base = "https://api.subsource.net/api/v1";
  const headers = { "X-API-Key": key };
  const search = new URLSearchParams({ searchType: "imdb", imdb: query.imdb });
  if (query.type === "episode") search.set("season", query.season);
  const found = await get("SubSource", `${base}/movies/search?${search}`, headers);
  const movies = found.data ?? found.results;
  if (!Array.isArray(movies)) throw new Error("SubSource returned an invalid movie search");
  const title = movies.find((movie) => {
    const season = movie.season ?? movie.seasonNumber;
    const imdb = movie.imdbId ?? movie.imdb_id;
    if (imdb && String(imdb).replace(/^tt/, "") !== query.imdb.slice(2)) return false;
    return query.type === "episode" ? movie.type !== "movie" && (season == null || Number(season) === query.season) : !Number(season);
  });
  const id = title?.movieId ?? title?.id;
  if (!/^\d+$/.test(id ?? "")) return [];
  const candidates = [];
  for (const lang of selected) {
    const queryParams = new URLSearchParams({ movieId: id, language: LANGUAGES[lang][1], limit: 30 });
    if (query.type === "episode") {
      queryParams.set("seasonNumber", query.season);
      queryParams.set("episodeNumber", query.episode);
    }
    const answer = await get("SubSource", `${base}/subtitles?${queryParams}`, headers);
    const entries = answer.data ?? answer.subtitles;
    if (!Array.isArray(entries)) throw new Error("SubSource returned an invalid subtitle list");
    for (const entry of entries) {
      const id = entry.subtitleId ?? entry.id;
      if (!/^\d+$/.test(id ?? "") || !episodeMatch(entry, query)) continue;
      const release = Array.isArray(entry.releaseInfo) ? entry.releaseInfo[0] : entry.releaseInfo ?? entry.release_name;
      candidates.push({ id: `subsource:${id}`, lang, provider: "SubSource", release,
        hi: Boolean(entry.hearingImpaired), forced: Boolean(entry.foreignParts), downloads: entry.downloadCount });
    }
  }
  return candidates;
}

export default {
  // No titles: a sync only says whether a provider key is set, so the app shows it on the addon.
  items({ config }) {
    if (!config.subdl_key && !config.subsource_key) throw new Error(NO_KEY);
    return [];
  },

  open() {
    throw new Error("Subtitle Finder has no titles to play");
  },

  async subtitles(query, { config }) {
    const selected = languages(query.languages);
    if (!selected.length) return [];
    const providers = [];
    if (config.subdl_key) providers.push(named("SubDL", subdl(query, selected, config.subdl_key)));
    if (config.subsource_key) providers.push(named("SubSource", subsource(query, selected, config.subsource_key)));
    if (!providers.length) throw new Error(NO_KEY);
    const results = await Promise.allSettled(providers);
    const available = results.filter((result) => result.status === "fulfilled");
    const failed = results.filter((result) => result.status === "rejected").map((result) => result.reason.message);
    if (!available.length) throw new Error(failed.join("; "));
    // A search can answer with subtitles or an error, not both, so the log says which provider failed.
    for (const line of failed) console.warn(`${line}; the other provider's subtitles are shown`);
    return available.flatMap((result) => result.value);
  },

  subtitle(id, { config }) {
    const [provider, key] = id.split(":");
    if (provider === "subdl" && /^[a-z\d][\w.-]*(?:\/[a-z\d][\w.-]*)?$/i.test(key ?? "") && config.subdl_key) {
      return { url: `https://dl.subdl.com/subtitle/${key}`, headers: { "X-API-Key": config.subdl_key } };
    }
    if (provider === "subsource" && /^\d+$/.test(key ?? "") && config.subsource_key) {
      return { url: `https://api.subsource.net/api/v1/subtitles/${key}/download`, headers: { "X-API-Key": config.subsource_key } };
    }
    throw new Error("Unknown subtitle ID");
  },
};
