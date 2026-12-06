function archiveLink(value) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password &&
        (url.hostname === "archive.org" || url.hostname.endsWith(".archive.org"))) return url.href;
  } catch {
    // Older catalog records can contain incomplete links.
  }
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

/** LibriVox's titles carry HTML entities, such as `Origin &amp; Design` and `Act&nbsp;1`. */
function decode(text) {
  if (typeof text !== "string") return text;
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code === 0xa0 ? 0x20 : code) : entity;
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

export default {
  async items({ config, last_sync }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Maximum books must be between 1 and 50");
    const language = config.language?.trim().toLowerCase();
    const pageSize = language ? 25 : limit;
    const query = { format: "json", extended: "1", coverart: "1", sort_order: "desc", limit: pageSize };
    for (const field of ["title", "author", "genre"]) {
      if (config[field]?.trim()) query[field] = config[field].trim();
    }

    const items = [];
    const links = {};
    const books = new Set();
    // Language is returned by LibriVox but isn't a server-side filter.
    for (let offset = 0; offset < 500 && books.size < limit; offset += pageSize) {
      const response = await fetch(`https://librivox.org/api/feed/audiobooks?${new URLSearchParams({ ...query, offset })}`);
      // LibriVox answers 404 {"error": "Audiobooks could not be found"} for a search with no
      // results, and for a page past the last one.
      if (response.status === 404) break;
      if (!response.ok) throw new Error(`LibriVox answered ${response.status}`);
      const page = await response.json();
      if (page.error === "No records found") break;
      if (!Array.isArray(page.books)) throw new Error("LibriVox returned an invalid catalog response");
      for (const book of page.books) {
        if (books.has(book.id) || !book.id || (language && book.language?.toLowerCase() !== language)) continue;
        const author = (book.authors ?? []).map((person) => [person.first_name, person.last_name]
          .map(decode).filter(Boolean).join(" ")).filter(Boolean).join(", ") || "Unknown author";
        const poster = archiveLink(book.coverart_jpg);
        const album = { title: decode(book.title), poster };
        // Some books number their sections from 0 (an introduction), which would share track 1.
        const sections = book.sections ?? [];
        const first = sections.some((section) => String(section.section_number).trim() === "0") ? 1 : 0;
        let included = false;
        for (const [index, section] of sections.entries()) {
          const url = archiveLink(section.listen_url);
          if (!url || !section.id) continue;
          const id = `lv-${book.id}-${section.id}`;
          if (Object.hasOwn(links, id)) continue;
          const number = Number(section.section_number);
          const track = Number.isInteger(number) && number >= 0 && String(section.section_number).trim() !== "" ? number + first : index + 1;
          links[id] = url;
          items.push({
            id, path: `librivox/${book.id}/${section.id}.mp3`, kind: "track", track,
            display: { title: decode(section.title)?.trim() || `Chapter ${track}`, artist: { title: author }, album },
          });
          included = true;
        }
        if (included) books.add(book.id);
        if (books.size === limit) break;
      }
      if (page.books.length < pageSize) break;
    }
    if (!items.length) {
      // Nothing to show is no failure: rex keeps what it has, and the app shows why.
      const warning = "No playable LibriVox books matched your settings. Author is a last name, and a title leaves out its leading article";
      console.warn(warning);
      return { items: [], warnings: [warning] };
    }
    const prior = storage.get("playback");
    storage.set("playback", { since: last_sync, current: links, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    return { items };
  },

  open(id) {
    const links = storage.get("playback");
    const url = links?.current[id] ?? links?.previous?.[id];
    if (!url) throw new Error("This LibriVox chapter is no longer in the selection");
    return { url };
  },
};
