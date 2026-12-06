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
      if (!response.ok) throw new Error(`LibriVox answered ${response.status}`);
      const page = await response.json();
      if (page.error === "No records found") break;
      if (!Array.isArray(page.books)) throw new Error("LibriVox returned an invalid catalog response");
      for (const book of page.books) {
        if (books.has(book.id) || !book.id || (language && book.language?.toLowerCase() !== language)) continue;
        const author = (book.authors ?? []).map((person) => [person.first_name, person.last_name]
          .filter(Boolean).join(" ")).filter(Boolean).join(", ") || "Unknown author";
        const poster = archiveLink(book.coverart_jpg);
        const album = { title: book.title, poster };
        let included = false;
        for (const [index, section] of (book.sections ?? []).entries()) {
          const url = archiveLink(section.listen_url);
          if (!url || !section.id) continue;
          const id = `lv-${book.id}-${section.id}`;
          if (Object.hasOwn(links, id)) continue;
          const track = Number(section.section_number) || index + 1;
          links[id] = url;
          items.push({
            id, path: `librivox/${book.id}/${section.id}.mp3`, kind: "track", track,
            display: { title: section.title?.trim() || `Chapter ${track}`, artist: { title: author }, album },
          });
          included = true;
        }
        if (included) books.add(book.id);
        if (books.size === limit) break;
      }
      if (page.books.length < pageSize) break;
    }
    if (!items.length) throw new Error("No playable LibriVox books matched your settings");
    const prior = storage.get("playback");
    storage.set("playback", { since: last_sync, current: links, previous: prior?.since === last_sync ? prior?.previous : prior?.current });
    return items;
  },

  open(id) {
    const links = storage.get("playback");
    const url = links?.current[id] ?? links?.previous?.[id];
    if (!url) throw new Error("This LibriVox chapter is no longer in the selection");
    return { url };
  },
};
