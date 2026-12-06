const PAGE_SIZE = 50;
const ITEM_ID = /^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;

function connection(config) {
  const address = config.server.trim();
  const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "");
  const scope = hash("sha256", base);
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

function artworkUrl(item, base, scope) {
  if (!base || !item?.ImageTags?.Primary || !ITEM_ID.test(item.Id)) return undefined;
  const tag = item.ImageTags.Primary;
  const key = hash("sha256", `${scope}:${item.Id}:${tag}`);
  storage.set(`artwork:${key}`, { scope, id: item.Id, tag });
  return `${base}${key}`;
}

export default {
  async items({ config, cursor, artwork_url }) {
    const { scope, get } = connection(config);
    const { libraries, offset } = cursor ?? { libraries: await libraryIds(config, get), offset: 0 };
    const [library, ...remaining] = libraries;
    if (!library) throw new Error("Jellyfin has no accessible libraries");
    const listing = await get("/Items", {
      ParentId: library, Recursive: "true", IncludeItemTypes: "Movie,Episode", Fields: "Overview,ProviderIds,MediaSources",
      StartIndex: offset, Limit: PAGE_SIZE, SortBy: "SortName,DateCreated", EnableTotalRecordCount: "true",
    });
    if (!Array.isArray(listing.Items)) throw new Error("Jellyfin returned an invalid title list");
    const shows = new Map();
    const ids = [...new Set(listing.Items.map((item) => item.SeriesId).filter((id) => ITEM_ID.test(id ?? "")))];
    if (ids.length) {
      const series = await get("/Items", { Ids: ids.join(","), Fields: "ProviderIds,Overview" });
      if (!Array.isArray(series.Items)) throw new Error("Jellyfin returned an invalid series list");
      for (const item of series.Items) shows.set(item.Id, item);
    }
    const items = [];
    for (const item of listing.Items) {
      if (!ITEM_ID.test(item.Id) || !item.Name || item.IsFolder || !["Movie", "Episode"].includes(item.Type)) continue;
      const episode = item.Type === "Episode";
      if (episode && (!ITEM_ID.test(item.SeriesId ?? "") || !Number.isInteger(item.ParentIndexNumber) || !(item.IndexNumber > 0))) continue;
      const media = item.MediaSources?.find((source) => source.Protocol === "File") ?? item.MediaSources?.[0];
      const container = media?.Container?.split(",")[0];
      const extension = /^[a-z\d]{2,6}$/i.test(container ?? "") ? container.toLowerCase() : "mp4";
      const series = shows.get(item.SeriesId);
      const showKey = episode ? `${scope}-${item.SeriesId}` : undefined;
      const ids = providerIds(episode ? series?.ProviderIds : item.ProviderIds);
      const show = episode ? { title: series?.Name ?? item.SeriesName, summary: series?.Overview, poster: artworkUrl(series, artwork_url, scope) } : undefined;
      const date = item.PremiereDate?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
      const id = `${scope}:${item.Id}:${encodeURIComponent(media?.Id ?? "")}`;
      items.push({
        id, path: `${episode ? "jellyfin-shows" : "jellyfin-movies"}/${showKey ?? scope}/${item.Id}.${extension}`,
        kind: episode ? "episode" : "movie", ids, name: showKey ?? item.Name,
        release: episode ? `jellyfin:${showKey}:${item.ParentIndexNumber}` : undefined,
        season: episode ? item.ParentIndexNumber : undefined, episode: episode ? item.IndexNumber : undefined,
        display: { title: item.Name, summary: item.Overview, date, thumb: artworkUrl(item, artwork_url, scope), show },
      });
    }
    const nextOffset = offset + listing.Items.length;
    const more = listing.Items.length > 0 && (Number.isFinite(listing.TotalRecordCount) ? nextOffset < listing.TotalRecordCount : listing.Items.length === PAGE_SIZE);
    return { items, next: more ? { libraries, offset: nextOffset } : remaining.length ? { libraries: remaining, offset: 0 } : null };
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
