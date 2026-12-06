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

async function artistConcerts(artist, limit) {
  const quoted = artist.replace(/["\\]/g, "\\$&");
  const matches = [];
  const rows = 50;
  for (let page = 1; page <= 20 && matches.length < limit; page += 1) {
    const query = new URLSearchParams([
      ["q", `collection:etree AND creator:"${quoted}"`], ["rows", rows], ["page", page],
      ["fl[]", "identifier"], ["fl[]", "creator"], ["sort[]", "date desc"], ["sort[]", "identifier asc"], ["output", "json"],
    ]);
    const { response } = await archiveJson(`/advancedsearch.php?${query}`);
    if (!Array.isArray(response?.docs)) throw new Error("Internet Archive returned an invalid concert search response");
    for (const hit of response.docs) {
      const creators = Array.isArray(hit.creator) ? hit.creator : [hit.creator];
      if (IDENTIFIER.test(hit.identifier ?? "") && creators.some((name) => label(name)?.toLowerCase() === artist.toLowerCase())) {
        matches.push(hit.identifier);
        if (matches.length === limit) break;
      }
    }
    if (response.docs.length < rows) break;
  }
  return matches;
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

export default {
  async items({ config }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error("Latest concerts per artist must be between 1 and 25");
    const selected = new Set(config.concerts.map(concertId));
    for (const artist of new Set(config.artists.map((entry) => entry.trim()).filter(Boolean))) {
      for (const concert of await artistConcerts(artist, limit)) selected.add(concert);
    }
    if (!selected.size) throw new Error("Enter a Live Music Archive concert link or a matching artist name");

    const items = [];
    for (const concert of selected) {
      const { metadata, files } = await archiveJson(`/metadata/${concert}`);
      const collections = Array.isArray(metadata?.collection) ? metadata.collection : [metadata?.collection];
      if (!collections.includes("etree") || !Array.isArray(files)) throw new Error(`Internet Archive item ${concert} is not a Live Music Archive concert`);
      const artist = label(metadata.creator) || "Unknown artist";
      const title = label(metadata.title) || concert;
      const date = label(metadata.date)?.match(/^\d{4}(?:-\d{2}-\d{2})?$/)?.[0];
      const album = { title, date, poster: `${ARCHIVE}/services/img/${concert}` };
      for (const [index, file] of audioFiles(files).entries()) {
        const id = `${concert}/${file.name}`;
        const extension = file.name.toLowerCase().split(".").at(-1);
        items.push({
          id, path: `concerts/${hash("sha256", artist)}/${concert}/${hash("sha256", id)}.${extension}`,
          kind: "track", track: index + 1,
          display: { title: label(file.title) || file.name.replace(/\.[^.]+$/, ""), artist: { title: artist }, album },
        });
      }
    }
    if (!items.length) throw new Error("The selected concerts have no playable MP3 or FLAC tracks");
    return items;
  },

  open(id) {
    const slash = id.indexOf("/");
    const concert = id.slice(0, slash);
    const file = id.slice(slash + 1).split("/");
    if (slash < 1 || !IDENTIFIER.test(concert) || file.some((part) => !part || part === "." || part === "..")) throw new Error("Invalid Live Music Archive track");
    return { url: `${ARCHIVE}/download/${concert}/${file.map(encodeURIComponent).join("/")}` };
  },
};
