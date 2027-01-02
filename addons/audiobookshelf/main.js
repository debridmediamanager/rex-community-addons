const PAGE_SIZE = 25;
// WMA and Matroska audio need rex-addons from 2026-12-06 on, which keeps a track's extension.
const FORMATS = new Set(["aac", "aif", "aiff", "ape", "dsf", "flac", "m4a", "mka", "mp3", "ogg", "wav", "wma", "wv"]);

function connection(config) {
  const address = config.server.trim();
  const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "").replace(/\/api$/, "");
  const api = `${base}/api`;
  // The key of this server in every id: the address as first synced, kept in storage so that a
  // new address for the same server (another IP, a name, a proxy) keeps every id. Another server
  // has other item ids, so its titles get ids of their own under the same key all the same.
  const scope = storage.get("server") ?? hash("sha256", api);
  const headers = { Authorization: `Bearer ${config.token}` };
  async function get(path) {
    const response = await fetch(`${api}${path}`, { headers });
    if (!response.ok) throw new Error(`Audiobookshelf answered ${response.status}`);
    return response.json();
  }
  return { api, scope, headers, get };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Audiobookshelf keeps a book's description as HTML; Plex shows a summary as plain text.
function plain(html) {
  return html.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]*>/g, "")
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? entity;
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/\n{3,}/g, "\n\n").trim();
}

// What no sync has listed for 30 days is forgotten. Not sooner: rex may refuse the sync that left
// a title out (more than half gone) and keep showing it, and its picture must still answer.
const FORGET_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

function forget(prefixes, sync) {
  for (const prefix of prefixes) {
    for (const key of storage.keys(prefix)) {
      const value = storage.get(key);
      // A key an older version wrote has no time: its 30 days start now.
      if (typeof value?.sync !== "number") storage.set(key, { ...value, sync });
      else if (sync - value.sync > FORGET_AFTER_MS) storage.delete(key);
    }
  }
}

const extensionOf = (file) => (file.metadata?.ext || file.metadata?.filename?.split(".").at(-1) || "").replace(/^\./, "").toLowerCase();

function formatFor(file) {
  const extension = extensionOf(file);
  if (["m4b", "mp4"].includes(extension)) return "m4a";
  if (["oga", "opus"].includes(extension)) return "ogg";
  return FORMATS.has(extension) ? extension : undefined;
}

async function bookLibraries(config, get) {
  const { libraries } = await get("/libraries");
  if (!Array.isArray(libraries)) throw new Error("Audiobookshelf returned an invalid library list");
  const books = libraries.filter((library) => library.mediaType === "book");
  if (!config.libraries.length) return books.map((library) => library.id);
  return [...new Set(config.libraries.map((input) => {
    const name = input.trim().toLowerCase();
    const matches = books.filter((library) => library.id.toLowerCase() === name || library.name.toLowerCase() === name);
    if (matches.length !== 1) throw new Error(`Enter the exact name or ID of a unique book library: ${input}`);
    return matches[0].id;
  }))];
}

export default {
  async items({ config, cursor, artwork_url }) {
    const { scope, get } = connection(config);
    const { libraries, page, sync } = cursor ?? { libraries: await bookLibraries(config, get), page: 0, sync: Date.now() };
    const [library, ...remaining] = libraries;
    if (!library) throw new Error("The Audiobookshelf key cannot access a book library");
    const answer = await get(`/libraries/${encodeURIComponent(library)}/items?page=${page}&limit=${PAGE_SIZE}&sort=addedAt`);
    if (!Array.isArray(answer.results)) throw new Error("Audiobookshelf returned an invalid book list");
    if (storage.get("server") === undefined) storage.set("server", scope);
    const items = [];
    const warnings = [];
    for (const listed of answer.results) {
      if (listed.isMissing || listed.isInvalid) continue;
      const item = await get(`/items/${encodeURIComponent(listed.id)}?expanded=1`);
      const { media } = item;
      if (!Array.isArray(media?.audioFiles)) throw new Error("Audiobookshelf returned an invalid book record");
      const details = media.metadata ?? {};
      const title = details.title || "Untitled audiobook";
      const author = details.authorName || (details.authors ?? []).map((person) => person?.name ?? person).filter(Boolean).join(", ") || "Unknown author";
      const date = /^\d{4}$/.test(String(details.publishedYear)) ? String(details.publishedYear) : undefined;
      const book = hash("sha256", `${scope}:${item.id}`);
      // The HTML first: Audiobookshelf's descriptionPlain runs its paragraphs together.
      const album = { title, date, summary: (details.description ? plain(details.description) : "") || details.descriptionPlain?.trim() || undefined };
      if (artwork_url && media.coverPath) {
        storage.set(`artwork:${book}`, { scope, id: item.id, sync });
        album.poster = `${artwork_url}${book}`;
      }
      const files = media.audioFiles.filter((file) => !file.exclude && !file.isInvalid)
        .sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
      const skipped = new Map();
      // A track's number is its place among the files listed, so one left out leaves no gap.
      let track = 0;
      for (const file of files) {
        const format = formatFor(file);
        if (file.ino === undefined || file.ino === null) continue;
        if (!format) {
          const extension = extensionOf(file) || "unknown";
          skipped.set(extension, (skipped.get(extension) ?? 0) + 1);
          continue;
        }
        track += 1;
        const id = `${scope}:${encodeURIComponent(item.id)}:${encodeURIComponent(file.ino)}`;
        items.push({
          id, path: `audiobookshelf/${hash("sha256", author)}/${book}/${hash("sha256", id)}.${format}`,
          kind: "track", track,
          display: { title: file.metaTags?.tagTitle || (files.length === 1 ? title : file.metadata?.filename?.replace(/\.[^.]+$/, "")) || `Track ${track}`, artist: { title: author }, album },
        });
      }
      for (const [extension, count] of skipped) {
        const line = `${author} - ${title}: ${count} .${extension} file${count === 1 ? "" : "s"} left out, a format rex cannot take from this addon`;
        console.warn(line);
        warnings.push(line);
      }
    }
    const more = Number.isFinite(answer.total) ? (page + 1) * PAGE_SIZE < answer.total : answer.results.length === PAGE_SIZE;
    const next = more ? { libraries, page: page + 1, sync } : remaining.length ? { libraries: remaining, page: 0, sync } : null;
    if (!next) forget(["artwork:"], sync);
    return warnings.length ? { items, next, warnings } : { items, next };
  },

  open(id, { config }) {
    const { api, scope, headers } = connection(config);
    const [server, item, file] = id.split(":");
    if (server !== scope || !item || !file) throw new Error("This book is not on the configured Audiobookshelf server");
    return { url: `${api}/items/${item}/file/${file}`, headers };
  },

  artwork(key, { config }) {
    const { api, scope, headers } = connection(config);
    const cover = storage.get(`artwork:${key}`);
    return cover?.scope === scope ? { url: `${api}/items/${encodeURIComponent(cover.id)}/cover?width=600`, headers } : null;
  },
};
