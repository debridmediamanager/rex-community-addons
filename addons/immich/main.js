const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function connection(config) {
  const address = config.server.trim();
  const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "").replace(/\/api$/, "");
  const api = `${base}/api`;
  const scope = hash("sha256", api);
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

function dateOf(asset) {
  return (asset.localDateTime || asset.fileCreatedAt || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
}

export default {
  async items({ config, cursor, artwork_url }) {
    const { scope, request } = connection(config);
    let remaining = cursor?.albums;
    if (!remaining) {
      const albums = await request("/albums");
      if (!Array.isArray(albums)) throw new Error("Immich returned an invalid album list");
      remaining = [...new Set(config.albums.map((entry) => albumId(entry.trim(), albums)))];
    }
    const [selected, ...next] = remaining;
    if (!selected) return { items: [] };
    const album = await request(`/albums/${selected}`);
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
      storage.set(`artwork:${key}`, { scope, asset: album.albumThumbnailAssetId });
      show.poster = `${artwork_url}${key}`;
    }
    const key = `${scope}-${selected}`;
    const items = [];
    const videos = assets.filter((asset) => asset.type === "VIDEO" && UUID.test(asset.id))
      .sort((a, b) => (dateOf(a) ?? "").localeCompare(dateOf(b) ?? "") ||
        (a.localDateTime ?? a.fileCreatedAt ?? "").localeCompare(b.localDateTime ?? b.fileCreatedAt ?? ""));
    for (const asset of videos) {
      const id = `${scope}:${selected}:${asset.id}`;
      const date = dateOf(asset);
      const season = date ? Number(date.slice(0, 4)) : 1;
      const sequence = `sequence:${key}:${season}`;
      let episode = storage.get(`episode:${id}:${season}`);
      if (episode === undefined) {
        episode = (storage.get(sequence) ?? 0) + 1;
        storage.set(sequence, episode);
        storage.set(`episode:${id}:${season}`, episode);
      }
      const title = asset.originalFileName?.replace(/\.[^.]+$/, "") || "Untitled video";
      items.push({
        id, path: `immich/${key}/${asset.id}.mp4`, kind: "episode", name: key, season, episode,
        release: `immich:${key}:${season}`,
        display: { title, date, summary: asset.exifInfo?.description || undefined, show },
      });
    }
    return { items, next: nextPage ? { albums: remaining, page: nextPage } : next.length ? { albums: next } : null };
  },

  open(id, { config }) {
    const { api, scope, headers } = connection(config);
    const [server, album, asset] = id.split(":");
    if (server !== scope || !UUID.test(album ?? "") || !UUID.test(asset ?? "")) throw new Error("This video is not on the configured Immich server");
    return { url: `${api}/assets/${asset}/video/playback`, headers };
  },

  artwork(key, { config }) {
    const { api, scope, headers } = connection(config);
    const cover = storage.get(`artwork:${key}`);
    return cover?.scope === scope ? { url: `${api}/assets/${cover.asset}/thumbnail?size=preview`, headers } : null;
  },
};
