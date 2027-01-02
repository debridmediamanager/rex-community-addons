async function videos(path, language, token) {
  const wanted = language.toLowerCase();
  const langs = [...new Set([wanted.split("-")[0], "en"])];
  const query = new URLSearchParams({ language, include_video_language: langs.join(",") });
  const key = /^[a-f\d]{32}$/i.test(token) ? token : null;
  if (key) query.set("api_key", key);
  const response = await fetch(`https://api.themoviedb.org/3/${path}/videos?${query}`, { headers: key ? {} : { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`TMDB videos answered HTTP ${response.status}`);
  const { results } = await response.json();
  if (!Array.isArray(results)) throw new Error("TMDB returned an invalid video list");
  return results.filter((video) => video.site === "YouTube" && langs.includes(video.iso_639_1) && /^[\w-]{11}$/.test(video.key ?? ""))
    .sort((a, b) => langs.indexOf(a.iso_639_1) - langs.indexOf(b.iso_639_1) || Number(b.size) - Number(a.size));
}

// A recap's name in the languages TMDB lists them in. `\b` is ASCII-only, so it never ends a word
// on "é": letters and digits of any script mark the word's edges instead.
const RECAP = /(?<![\p{L}\p{N}])(?:recap|previously|rückblick|résumé|récap)(?![\p{L}\p{N}])/iu;

/** The trailer: an official Trailer, else an official Teaser, else any trailer or teaser. */
function trailerOf(list) {
  return list.find((video) => video.official && video.type === "Trailer") ?? list.find((video) => video.official && video.type === "Teaser") ??
    list.find((video) => ["Trailer", "Teaser"].includes(video.type));
}

/** A season's recap: an official video named as one, else one TMDB types as a Recap. */
function recapOf(list) {
  return list.find((video) => video.official && RECAP.test(video.name ?? "")) ?? list.find((video) => video.official && video.type === "Recap");
}

// What rex-addons says when the YouTube addon is missing, disabled or signed out.
const UNREACHABLE = /^(the addon youtube is not installed|.+ is disabled: enable it first|sign in to )/;
const YOUTUBE_UPDATE = "Update the YouTube addon to 1.3.0 or newer: Trailers and Recaps plays videos through its playVideo()";

// What the YouTube addon throws for a function an older version lacks, said as what to do.
async function youtube(name, ...args) {
  try {
    return await addons.call("youtube", name, ...args);
  } catch (error) {
    if (/exports no (?:playVideo|playlistVideos)\(\)/.test(error.message)) throw new Error(YOUTUBE_UPDATE);
    throw error;
  }
}

// The best picture and sound up to the YouTube addon's Highest quality plays for a title only once
// this addon has probed it so and sends that probe with it. A title without one (listed by 1.0.0
// and probed by rex-addons then, or new and not probed yet) plays as YouTube's playVideo() answered
// 1.3.0's callers, its 360p file first, which is what rex-addons probes it with. So what plays
// always matches what rex was told.
const PROBES = "probes";
const PROBES_PER_SYNC = 10;

async function probeBest(entries) {
  const known = storage.get(PROBES) ?? {};
  const probes = {};
  let probed = 0;
  for (const [id, video] of entries) {
    if (known[id]) probes[id] = known[id];
    else if (probed < PROBES_PER_SYNC) {
      probed += 1;
      try {
        const answer = await youtube("playVideo", video, { quality: "best" });
        const { format, streams } = await ffprobe(answer.url ?? answer, answer.headers ? { headers: answer.headers } : undefined);
        probes[id] = { format, streams };
      } catch (error) {
        // Not about this video, and the same for every one: the sync fails with it, and rex keeps what it has.
        if (error.message === YOUTUBE_UPDATE || UNREACHABLE.test(error.message)) throw error;
        console.warn(`${id}: ${error.message}`);
      }
    }
  }
  storage.set(PROBES, probes);
  return probes;
}

const playback = (id) => ((storage.get(PROBES) ?? {})[id] ? [{ quality: "best" }] : []);

export default {
  async items({ config }) {
    // An empty ID is refused at once by a YouTube addon that has playVideo(); an older one says it
    // lacks it. One that can't be asked fails the sync with why, and rex keeps the extras it has.
    try {
      await youtube("playVideo", "");
    } catch (error) {
      if (error.message === YOUTUBE_UPDATE || UNREACHABLE.test(error.message)) throw error;
    }
    const items = [];
    const seen = new Set();
    // The video each title's extra was made from: while TMDB still lists it, it stays, so a list
    // in another order never turns the extra into another one with another id.
    const chosen = storage.get("chosen") ?? {};
    const keep = {};
    for (const entry of config.titles) {
      const target = /^(movie|show)\s+([1-9]\d*)(?:\s+season\s+(\d+))?$/i.exec(entry.trim());
      if (!target || target[1].toLowerCase() === "movie" && target[3]) throw new Error(`Use movie ID, show ID or show ID season NUMBER: ${entry}`);
      const kind = target[1].toLowerCase();
      const [, , id, season] = target;
      const list = await videos(`${kind === "movie" ? "movie" : "tv"}/${id}${season ? `/season/${season}` : ""}`, config.language, config.token);
      for (const [type, pick] of [["trailer", trailerOf], ["featurette", season ? recapOf : null]]) {
        if (!pick) continue;
        const slot = `${kind}-${id}-${season ?? "title"}-${type}`;
        const video = list.find((video) => video.key === chosen[slot]) ?? pick(list);
        if (!video) continue;
        keep[slot] = video.key;
        const key = `${kind}-${id}-${season ?? "title"}-${video.key}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const title = season ? `Season ${season} · ${video.name}` : video.name;
        items.push({ id: key, path: `trailers/${key}.mp4`, name: title, kind: "extra", extra_type: type,
          extra_for: { kind, ids: { tmdb: id } }, display: { title } });
      }
    }
    storage.set("chosen", keep);
    const probes = await probeBest(items.map((item) => [item.id, item.id.slice(-11)]));
    return items.map((item) => (probes[item.id] ? { ...item, media_info: probes[item.id] } : item));
  },

  open(id) {
    const key = id.match(/^(?:movie|show)-\d+-(?:title|\d+)-([\w-]{11})$/)?.[1];
    if (!key) throw new Error("Unknown trailer or recap");
    return youtube("playVideo", key, ...playback(id));
  },
};
