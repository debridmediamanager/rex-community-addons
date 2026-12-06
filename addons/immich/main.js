const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function connection(config) {
  const address = config.server.trim();
  const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "").replace(/\/api$/, "");
  const api = `${base}/api`;
  // The key of this server in every id: the address as first synced, kept in storage so that a
  // new address for the same server (another IP, a name, a proxy) keeps every id. Another server
  // has other item ids, so its titles get ids of their own under the same key all the same.
  const scope = storage.get("server") ?? hash("sha256", api);
  const headers = { "x-api-key": config.api_key };
  async function request(path, body) {
    const response = await fetch(`${api}${path}`, body ? {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : { headers });
    if (!response.ok) throw new Error(`Immich ${path} answered ${response.status}`);
    return response.json();
  }
  return { api, scope, headers, request };
}

function albumId(value, albums) {
  const id = value.match(/(?:^|\/albums\/)([\da-f-]{36})(?:$|[?#])/i)?.[1];
  if (UUID.test(id ?? "")) return id;
  const matches = albums.filter((album) => album.albumName?.toLowerCase() === value.toLowerCase());
  if (matches.length > 1) throw new Error(`Several Immich albums are named ${value}. Use the album ID.`);
  if (!matches.length) throw new Error(`Immich album not found: ${value}`);
  return matches[0].id;
}

// Whether the key may read an asset's original file (asset.download): a one-byte read of it.
async function mayDownload(api, headers, asset) {
  const response = await fetch(`${api}/assets/${asset}/original`, { headers: { ...headers, Range: "bytes=0-0" } });
  if (response.status === 403) return false;
  if (!response.ok) throw new Error(`Immich /assets/${asset}/original answered ${response.status}`);
  return true;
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

function dateOf(asset) {
  return (asset.localDateTime || asset.fileCreatedAt || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
}

export default {
  async items({ config, cursor, artwork_url }) {
    const { api, scope, headers, request } = connection(config);
    const sync = cursor?.sync ?? Date.now();
    let original = cursor?.original;
    let remaining = cursor?.albums;
    if (!remaining) {
      const albums = await request("/albums");
      if (!Array.isArray(albums)) throw new Error("Immich returned an invalid album list");
      remaining = [...new Set(config.albums.map((entry) => albumId(entry.trim(), albums)))];
    }
    const [selected, ...next] = remaining;
    if (!selected) return { items: [] };
    const album = await request(`/albums/${selected}`);
    if (storage.get("server") === undefined) storage.set("server", scope);
    let assets = album.assets;
    let nextPage;
    if (!Array.isArray(assets)) {
      const result = await request("/search/metadata", {
        albumIds: [selected], type: "VIDEO", withExif: true, order: "asc", page: cursor?.page ?? 1, size: 200,
      });
      assets = result.assets?.items;
      if (!Array.isArray(assets)) throw new Error("Immich returned an invalid album asset list");
      nextPage = result.assets.nextPage ? Number(result.assets.nextPage) : null;
    }
    const show = { title: album.albumName, summary: album.description || undefined };
    if (artwork_url && UUID.test(album.albumThumbnailAssetId ?? "")) {
      const key = hash("sha256", `${scope}:${album.albumThumbnailAssetId}`);
      storage.set(`artwork:${key}`, { scope, asset: album.albumThumbnailAssetId, sync });
      show.poster = `${artwork_url}${key}`;
    }
    const key = `${scope}-${selected}`;
    const items = [];
    const videos = assets.filter((asset) => asset.type === "VIDEO" && UUID.test(asset.id))
      .sort((a, b) => (dateOf(a) ?? "").localeCompare(dateOf(b) ?? "") ||
        (a.localDateTime ?? a.fileCreatedAt ?? "").localeCompare(b.localDateTime ?? b.fileCreatedAt ?? ""));
    // Whether the key may download originals, asked once a sync: a key that lost asset.download
    // can't play the videos fixed on their originals, which keep them for their probes' sake.
    if (original === undefined && videos.length) original = await mayDownload(api, headers, videos[0].id);
    let refused = 0;
    for (const asset of videos) {
      const id = `${scope}:${selected}:${asset.id}`;
      const date = dateOf(asset);
      const season = date ? Number(date.slice(0, 4)) : 1;
      const sequence = `sequence:${key}:${season}`;
      // What open() plays, fixed the first time a video is listed so its probe stays true: its
      // original when the key may download it. A video an older version listed (it has an
      // episode number) keeps Immich's playback copy it was probed with.
      let play = storage.get(`play:${id}`)?.mode;
      if (!play) {
        if (storage.keys(`episode:${id}:`).length) play = "playback";
        else play = original ? "original" : "playback";
      }
      if (play === "original" && !original) refused += 1;
      storage.set(`play:${id}`, { mode: play, sync });
      const saved = storage.get(`episode:${id}:${season}`);
      let episode = typeof saved === "number" ? saved : saved?.episode;
      if (episode === undefined) {
        episode = (storage.get(sequence) ?? 0) + 1;
        storage.set(sequence, episode);
      }
      storage.set(`episode:${id}:${season}`, { episode, sync });
      const title = asset.originalFileName?.replace(/\.[^.]+$/, "") || "Untitled video";
      items.push({
        id, path: `immich/${key}/${asset.id}.mp4`, kind: "episode", name: key, season, episode,
        release: `immich:${key}:${season}`,
        display: { title, date, summary: asset.exifInfo?.description || undefined, show },
      });
    }
    const following = nextPage ? { albums: remaining, page: nextPage, sync, original } : next.length ? { albums: next, sync, original } : null;
    // Episode numbers and what each video plays are never forgotten: a video taken out of an album
    // and put back, or kept by rex through a refused sync, keeps its number rather than taking the
    // next one, and the file its probe was taken of.
    if (!following) forget(["artwork:"], sync);
    if (!refused) return { items, next: following };
    const warning = `${album.albumName}: ${refused} video${refused === 1 ? "" : "s"} play their original files, which this API key may no longer download: give it asset.download again`;
    console.warn(warning);
    return { items, next: following, warnings: [warning] };
  },

  async open(id, { config }) {
    const { api, scope, headers } = connection(config);
    const [server, album, asset] = id.split(":");
    if (server !== scope || !UUID.test(album ?? "") || !UUID.test(asset ?? "")) throw new Error("This video is not on the configured Immich server");
    const stored = storage.get(`play:${id}`)?.mode;
    if (stored === "original" && !(await mayDownload(api, headers, asset))) {
      throw new Error("Immich refused this video's original file: the API key needs asset.download");
    }
    const play = stored ?? (await mayDownload(api, headers, asset) ? "original" : "playback");
    return { url: `${api}/assets/${asset}/${play === "original" ? "original" : "video/playback"}`, headers };
  },

  artwork(key, { config }) {
    const { api, scope, headers } = connection(config);
    const cover = storage.get(`artwork:${key}`);
    return cover?.scope === scope ? { url: `${api}/assets/${cover.asset}/thumbnail?size=preview`, headers } : null;
  },
};
