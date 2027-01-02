const ARCHIVE = "https://archive.org";
const IDENTIFIER = /^[a-z\d][a-z\d_.-]*$/i;

async function archiveJson(path) {
  const response = await fetch(`${ARCHIVE}${path}`);
  if (!response.ok) throw new Error(`Internet Archive answered ${response.status}`);
  return response.json();
}

function concertId(input) {
  const text = input.trim();
  if (IDENTIFIER.test(text)) return text;
  try {
    const url = new URL(text);
    const id = url.pathname.match(/^\/details\/([a-z\d_.-]+)\/?$/i)?.[1];
    if (["archive.org", "www.archive.org"].includes(url.hostname) && IDENTIFIER.test(id ?? "")) return id;
  } catch {
    // Report the same settings error for a malformed link or identifier.
  }
  throw new Error("Use an Internet Archive concert link or identifier");
}

function label(value) {
  const entries = Array.isArray(value) ? value : [value];
  return entries.find((entry) => typeof entry === "string" && entry.trim())?.trim();
}

/**
 * An artist's latest shows, newest first: for each show date, the recordings of it the
 * Archive has (often several tapes of one night, and sometimes an upload still empty).
 */
async function artistShows(artist, limit) {
  const quoted = artist.replace(/["\\]/g, "\\$&");
  const shows = new Map();
  const rows = 50;
  // A few dates more than asked, for shows whose every recording turns out to have no audio.
  for (let page = 1; page <= 20 && shows.size <= limit + 2; page += 1) {
    const query = new URLSearchParams([
      ["q", `collection:etree AND creator:"${quoted}"`], ["rows", rows], ["page", page],
      ["fl[]", "identifier"], ["fl[]", "creator"], ["fl[]", "date"],
      ["sort[]", "date desc"], ["sort[]", "identifier asc"], ["output", "json"],
    ]);
    const { response } = await archiveJson(`/advancedsearch.php?${query}`);
    if (!Array.isArray(response?.docs)) throw new Error("Internet Archive returned an invalid concert search response");
    for (const hit of response.docs) {
      const creators = Array.isArray(hit.creator) ? hit.creator : [hit.creator];
      if (!IDENTIFIER.test(hit.identifier ?? "") || !creators.some((name) => label(name)?.toLowerCase() === artist.toLowerCase())) continue;
      const date = label(hit.date)?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? hit.identifier;
      if (!shows.has(date)) shows.set(date, []);
      shows.get(date).push({ identifier: hit.identifier });
    }
    if (response.docs.length < rows) break;
  }
  return [...shows].map(([date, recordings]) => ({ date, recordings }));
}

function audioFiles(files) {
  const available = files.filter((file) => file.private !== "true" && file.private !== true && typeof file.name === "string");
  const originals = new Map(available.map((file) => [file.name, file]));
  const mp3s = available.filter((file) => /\.mp3$/i.test(file.name));
  const standard = mp3s.filter((file) => file.format === "VBR MP3");
  const preferred = standard.length ? standard : mp3s;
  const lossless = available.filter((file) => /\.flac$/i.test(file.name));
  const tracks = (preferred.length ? preferred : lossless).map((file) => {
    const original = originals.get(file.original);
    return { ...file, title: file.title || original?.title, track: file.track || original?.track };
  });
  const trackNumbers = tracks.map((file) => parseInt(file.track, 10));
  const numbered = trackNumbers.every((number) => number > 0) && new Set(trackNumbers).size === tracks.length;
  return tracks.sort((a, b) => {
    if (!numbered) return a.name.localeCompare(b.name, "en", { numeric: true });
    const left = parseInt(a.track, 10) || Infinity;
    const right = parseInt(b.track, 10) || Infinity;
    return left === right ? a.name.localeCompare(b.name, "en", { numeric: true }) : left - right;
  });
}

/** A concert's metadata and tracks, or why it has none to play. */
async function concert(id) {
  const { metadata, files } = await archiveJson(`/metadata/${id}`);
  if (!metadata) return { missing: `Internet Archive has no item ${id}, or it was taken down` };
  const collections = Array.isArray(metadata.collection) ? metadata.collection : [metadata.collection];
  if (!collections.includes("etree") || !Array.isArray(files)) return { missing: `Internet Archive item ${id} is not a Live Music Archive concert` };
  const tracks = audioFiles(files);
  if (!tracks.length) return { missing: `Internet Archive item ${id} has no playable MP3 or FLAC tracks` };
  return { metadata, tracks };
}

export default {
  async items({ config }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error("Latest concerts per artist must be between 1 and 25");
    const artists = new Set(config.artists.map((entry) => entry.trim()).filter(Boolean));
    const chosen = new Map();
    const warnings = [];
    const unmatched = [];
    const kept = new Set();
    const pasted = new Set();
    for (const entry of config.concerts.filter((input) => input.trim())) {
      try {
        pasted.add(concertId(entry));
      } catch (error) {
        warnings.push(`${entry.trim()}: ${error.message}; left out`);
      }
    }
    for (const id of pasted) {
      const found = await concert(id);
      if (found.missing) warnings.push(`${found.missing}, left out`);
      else chosen.set(id, found);
    }
    for (const artist of artists) {
      let count = 0;
      const prefix = `show:${hash("sha256", artist.toLowerCase())}:`;
      const shows = await artistShows(artist, limit);
      // A search that found nothing this time forgets no choice.
      if (!shows.length) for (const key of storage.keys(prefix)) kept.add(key);
      for (const show of shows) {
        if (count === limit) break;
        // One recording per show: the one chosen before while the Archive still has it, so its
        // tracks keep their ids, else the first with audio in the Archive's order (by
        // identifier). Version 1.0 listed every recording in that order, so an update keeps the
        // first album it had of each show.
        const key = `${prefix}${show.date}`;
        const before = storage.get(key);
        const order = [...show.recordings].sort((a, b) => (b.identifier === before) - (a.identifier === before));
        for (const { identifier } of order) {
          const found = chosen.get(identifier) ?? await concert(identifier);
          if (found.missing) continue;
          chosen.set(identifier, found);
          storage.set(key, identifier);
          kept.add(key);
          count += 1;
          break;
        }
      }
      if (!count) unmatched.push(`${artist}: the Live Music Archive has no concert with audio under this artist name`);
    }
    for (const key of storage.keys("show:")) if (!kept.has(key)) storage.delete(key);
    if (!chosen.size && !warnings.length) {
      throw new Error(unmatched.length ? `${unmatched.join("; ")}. Check the spelling or enter a concert link`
        : "Enter a Live Music Archive concert link or a matching artist name");
    }
    warnings.push(...unmatched);
    for (const line of warnings) console.warn(line);

    const items = [];
    for (const [id, { metadata, tracks }] of chosen) {
      const artist = label(metadata.creator) || "Unknown artist";
      const title = label(metadata.title) || id;
      const date = label(metadata.date)?.match(/^\d{4}(?:-\d{2}-\d{2})?$/)?.[0];
      const album = { title, date, poster: `${ARCHIVE}/services/img/${id}` };
      for (const [index, file] of tracks.entries()) {
        const track = `${id}/${file.name}`;
        const extension = file.name.toLowerCase().split(".").at(-1);
        items.push({
          id: track, path: `concerts/${hash("sha256", artist)}/${id}/${hash("sha256", track)}.${extension}`,
          kind: "track", track: index + 1,
          display: { title: label(file.title) || file.name.replace(/\.[^.]+$/, ""), artist: { title: artist }, album },
        });
      }
    }
    return { items, warnings };
  },

  open(id) {
    const slash = id.indexOf("/");
    const concert = id.slice(0, slash);
    const file = id.slice(slash + 1).split("/");
    if (slash < 1 || !IDENTIFIER.test(concert) || file.some((part) => !part || part === "." || part === "..")) throw new Error("Invalid Live Music Archive track");
    return { url: `${ARCHIVE}/download/${concert}/${file.map(encodeURIComponent).join("/")}` };
  },
};
