const PAGE_SIZE = 50;
const ITEM_ID = /^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;

function connection(config) {
  const address = config.server.trim();
  const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "");
  // The key of this server in every id: the address as first synced, kept in storage so that a
  // new address for the same server (another IP, a name, a proxy) keeps every id. Another server
  // has other item ids, so its titles get ids of their own under the same key all the same.
  const scope = storage.get("server") ?? hash("sha256", base);
  const headers = { Authorization: `MediaBrowser Token="${encodeURIComponent(config.token.trim())}"` };
  async function get(path, params) {
    const query = params ? `?${new URLSearchParams(params)}` : "";
    const response = await fetch(`${base}${path}${query}`, { headers });
    if (!response.ok) throw new Error(`Jellyfin ${path} answered ${response.status}`);
    return response.json();
  }
  return { base, scope, headers, get };
}

async function libraryIds(config, get) {
  const { Items } = await get("/Library/MediaFolders");
  if (!Array.isArray(Items)) throw new Error("Jellyfin returned an invalid library list");
  if (!config.libraries.length) return Items.filter((item) => ITEM_ID.test(item.Id)).map((item) => item.Id);
  return [...new Set(config.libraries.map((input) => {
    const name = input.trim().toLowerCase();
    const matches = Items.filter((item) => ITEM_ID.test(item.Id) && (item.Id.toLowerCase() === name || item.Name?.toLowerCase() === name));
    if (matches.length !== 1) throw new Error(`Enter the exact name or ID of a unique Jellyfin library: ${input}`);
    return matches[0].Id;
  }))];
}

function providerIds(values) {
  const ids = {};
  const data = Object.fromEntries(Object.entries(values ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  if (/^tt\d+$/.test(data.imdb ?? "")) ids.imdb = data.imdb;
  for (const key of ["tmdb", "tvdb"]) {
    if (/^[1-9]\d*$/.test(data[key] ?? "")) ids[key] = data[key];
  }
  return Object.keys(ids).length ? ids : undefined;
}

function artworkUrl(item, base, scope, sync) {
  if (!base || !item?.ImageTags?.Primary || !ITEM_ID.test(item.Id)) return undefined;
  const tag = item.ImageTags.Primary;
  const key = hash("sha256", `${scope}:${item.Id}:${tag}`);
  storage.set(`artwork:${key}`, { scope, id: item.Id, tag, sync });
  return `${base}${key}`;
}

function extension(media) {
  const container = media?.Container?.split(",")[0];
  return /^[a-z\d]{2,6}$/i.test(container ?? "") ? container.toLowerCase() : "mp4";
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

export default {
  async items({ config, cursor, artwork_url }) {
    const { scope, get } = connection(config);
    const { libraries, offset, sync } = cursor ?? { libraries: await libraryIds(config, get), offset: 0, sync: Date.now() };
    const [library, ...remaining] = libraries;
    if (!library) throw new Error("Jellyfin has no accessible libraries");
    const listing = await get("/Items", {
      ParentId: library, Recursive: "true", IncludeItemTypes: "Movie,Episode", Fields: "Overview,ProviderIds,MediaSources",
      StartIndex: offset, Limit: PAGE_SIZE, SortBy: "SortName,DateCreated", EnableTotalRecordCount: "true",
      // Without it, films in a collection are listed as the collection, which is no film.
      CollapseBoxSetItems: "false",
    });
    if (!Array.isArray(listing.Items)) throw new Error("Jellyfin returned an invalid title list");
    if (storage.get("server") === undefined) storage.set("server", scope);
    const shows = new Map();
    const ids = [...new Set(listing.Items.map((item) => item.SeriesId).filter((id) => ITEM_ID.test(id ?? "")))];
    if (ids.length) {
      const series = await get("/Items", { Ids: ids.join(","), Fields: "ProviderIds,Overview" });
      if (!Array.isArray(series.Items)) throw new Error("Jellyfin returned an invalid series list");
      for (const item of series.Items) shows.set(item.Id, item);
    }
    const items = [];
    const warnings = [];
    for (const item of listing.Items) {
      if (!ITEM_ID.test(item.Id) || !item.Name || item.IsFolder || !["Movie", "Episode"].includes(item.Type)) continue;
      const episode = item.Type === "Episode";
      if (episode && (!ITEM_ID.test(item.SeriesId ?? "") || !Number.isInteger(item.ParentIndexNumber) || !(item.IndexNumber > 0))) continue;
      const media = item.MediaSources?.find((source) => source.Protocol === "File") ?? item.MediaSources?.[0];
      const series = shows.get(item.SeriesId);
      const showKey = episode ? `${scope}-${item.SeriesId}` : undefined;
      const ids = providerIds(episode ? series?.ProviderIds : item.ProviderIds);
      const show = episode ? { title: series?.Name ?? item.SeriesName, summary: series?.Overview, poster: artworkUrl(series, artwork_url, scope, sync) } : undefined;
      const date = item.PremiereDate?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
      const folder = `${episode ? "jellyfin-shows" : "jellyfin-movies"}/${showKey ?? scope}`;
      const release = episode ? `jellyfin:${showKey}:${item.ParentIndexNumber}` : undefined;
      const title = {
        kind: episode ? "episode" : "movie", ids, name: showKey ?? item.Name,
        season: episode ? item.ParentIndexNumber : undefined, episode: episode ? item.IndexNumber : undefined,
        episode_end: episode && Number.isInteger(item.IndexNumberEnd) && item.IndexNumberEnd > item.IndexNumber ? item.IndexNumberEnd : undefined,
        display: { title: item.Name, summary: item.Overview, date, thumb: artworkUrl(item, artwork_url, scope, sync), show },
      };
      items.push({ id: `${scope}:${item.Id}:${encodeURIComponent(media?.Id ?? "")}`, path: `${folder}/${item.Id}.${extension(media)}`, release, ...title });
      // Each other version is a file of its own, in a release of its own, so rex offers it as
      // another version of the title its ids name. Without ids rex would show it as a title of
      // its own, so it is left out, and the warnings say so.
      const others = (item.MediaSources ?? []).filter((version) => version !== media && ITEM_ID.test(version.Id ?? "") && version.Protocol === "File");
      if (!ids && others.length) {
        const line = `${item.Name}: ${others.length} other version${others.length === 1 ? "" : "s"} left out, as Jellyfin has no TMDB, TVDB or IMDb id for it`;
        console.warn(line);
        warnings.push(line);
      }
      for (const version of ids ? item.MediaSources ?? [] : []) {
        if (version === media || !ITEM_ID.test(version.Id ?? "") || version.Protocol !== "File") continue;
        items.push({
          id: `${scope}:${item.Id}:${encodeURIComponent(version.Id)}`, path: `${folder}/${item.Id}.${version.Id}.${extension(version)}`,
          release: `jellyfin:${showKey ?? scope}:${item.Id}:${version.Id}`, ...title,
        });
      }
    }
    const nextOffset = offset + listing.Items.length;
    const more = listing.Items.length > 0 && (Number.isFinite(listing.TotalRecordCount) ? nextOffset < listing.TotalRecordCount : listing.Items.length === PAGE_SIZE);
    const next = more ? { libraries, offset: nextOffset, sync } : remaining.length ? { libraries: remaining, offset: 0, sync } : null;
    if (!next) forget(["artwork:"], sync);
    return warnings.length ? { items, next, warnings } : { items, next };
  },

  open(id, { config }) {
    const { base, scope, headers } = connection(config);
    const [server, item, source] = id.split(":");
    if (server !== scope || !ITEM_ID.test(item ?? "")) throw new Error("This title is not on the configured Jellyfin server");
    const query = new URLSearchParams({ Static: "true" });
    if (source) query.set("MediaSourceId", decodeURIComponent(source));
    return { url: `${base}/Videos/${item}/stream?${query}`, headers };
  },

  artwork(key, { config }) {
    const { base, scope, headers } = connection(config);
    const image = storage.get(`artwork:${key}`);
    if (image?.scope !== scope) return null;
    const query = new URLSearchParams({ tag: image.tag, maxWidth: "600", format: "Jpg" });
    return { url: `${base}/Items/${image.id}/Images/Primary?${query}`, headers };
  },
};
