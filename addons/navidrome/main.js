const PAGE_SIZE = 25;
// WMA and MKA are left out: rex-addons names a probed file by its container (.asf, .mkv), which
// rex takes for a video, never a track.
// rex takes these as audio. WMA and Matroska audio need rex-addons from 2026-12-06 on, which keeps a
// track's extension: an older one renames them .asf and .mkv, which rex refuses as video.
const AUDIO = new Set(["flac", "mp3", "m4a", "aac", "ogg", "wav", "aif", "aiff", "ape", "wv", "dsf", "wma", "mka"]);
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function connection(config) {
  const address = config.server.trim();
  const url = new URL(address.includes("://") ? address : `http://${address}`);
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  const username = config.username?.trim();
  if (!config.api_key && (!username || !config.password)) throw new Error("Set your OpenSubsonic API key or username and password");
  // The key of this server in every id, made from the address and user name as first synced and
  // kept in storage: switching between a password and an API key, or to a new address for the
  // same server, keeps every id. 1.2.0 kept one per address, under scope:<address>. Another
  // server has other song ids, so its tracks get ids of their own under the same key all the same.
  const scope = storage.get("scope") ?? storage.get(`scope:${base}`) ?? hash("sha256", `${base}\n${username ?? ""}`);

  function endpoint(method, query = {}) {
    const params = new URLSearchParams({ v: "1.16.1", c: "rex-addons", f: "json", ...query });
    if (config.api_key) {
      params.set("apiKey", config.api_key);
    } else {
      const salt = crypto.randomUUID();
      params.set("u", username);
      params.set("s", salt);
      params.set("t", hash("md5", config.password + salt));
    }
    return `${base}/rest/${method}.view?${params}`;
  }

  async function get(method, query) {
    const response = await fetch(endpoint(method, query));
    if (!response.ok) throw new Error(`OpenSubsonic ${method} answered ${response.status}`);
    const data = (await response.json())["subsonic-response"];
    if (data?.status !== "ok") throw new Error(`OpenSubsonic ${method}: ${data?.error?.message || "invalid response"}`);
    return data;
  }

  return { scope, endpoint, get };
}

async function playlistPositions(get) {
  const result = await get("getPlaylists");
  const positions = Object.create(null);
  const names = new Set();
  for (const info of result.playlists?.playlist ?? []) {
    const { playlist } = await get("getPlaylist", { id: info.id });
    if (!playlist) throw new Error("OpenSubsonic returned an invalid playlist");
    const title = playlist.name?.trim();
    if (!title) continue;
    let name = title;
    for (let suffix = 2; names.has(name.toLowerCase()); suffix += 1) name = `${title} (${suffix})`;
    names.add(name.toLowerCase());
    for (const [index, song] of (playlist.entry ?? []).entries()) {
      if (song.id === undefined) continue;
      positions[song.id] ??= Object.create(null);
      positions[song.id][name] ??= index + 1;
    }
  }
  return positions;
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

function formatFor(song) {
  const suffix = song.suffix?.toLowerCase();
  if (["oga", "opus"].includes(suffix)) return "ogg";
  if (["alac", "m4b", "mp4"].includes(suffix)) return "m4a";
  if (AUDIO.has(suffix)) return suffix;
}

export default {
  async items({ config, cursor, artwork_url }) {
    const { scope, get } = connection(config);
    const offset = typeof cursor === "number" ? cursor : cursor?.offset ?? 0;
    const sync = cursor?.sync ?? Date.now();
    const positionsKey = `playlists:${scope}`;
    let positions = config.playlists && offset ? storage.get(positionsKey) : undefined;
    if (config.playlists && !positions) {
      positions = await playlistPositions(get);
      storage.set(positionsKey, positions);
    }
    const result = await get("getAlbumList2", { type: "alphabeticalByArtist", size: PAGE_SIZE, offset });
    if (!result.albumList2) throw new Error("OpenSubsonic returned an invalid album list");
    if (storage.get("scope") === undefined) {
      storage.set("scope", scope);
      for (const key of storage.keys("scope:")) storage.delete(key);
    }
    const albums = result.albumList2.album ?? [];
    const items = [];
    const warnings = [];
    const seen = new Set();
    for (const summary of albums) {
      const { album } = await get("getAlbum", { id: summary.id });
      if (!album) throw new Error("OpenSubsonic returned an invalid album");
      const artist = album.artist || "Unknown artist";
      const title = album.name || album.title || "Untitled album";
      const date = /^\d{4}$/.test(String(album.year)) ? String(album.year) : undefined;
      const albumKey = hash("sha256", `${scope}\n${album.id}`);
      const artistKey = hash("sha256", `${scope}\n${album.artistId || artist}`);
      let poster;
      if (artwork_url && album.coverArt) {
        const key = hash("sha256", `${scope}\n${album.coverArt}`);
        storage.set(`artwork:${key}`, { scope, id: album.coverArt, sync });
        poster = `${artwork_url}${key}`;
      }
      const mbid = !poster && UUID.test(album.musicBrainzId ?? "") ? album.musicBrainzId : undefined;
      const skipped = new Map();
      for (const [index, song] of (album.song ?? []).entries()) {
        const format = formatFor(song);
        if (!song.isVideo && !format && song.id !== undefined) {
          const suffix = song.suffix?.toLowerCase() || "unknown";
          skipped.set(suffix, (skipped.get(suffix) ?? 0) + 1);
        }
        if (song.isVideo || !format || song.id === undefined || seen.has(song.id)) continue;
        seen.add(song.id);
        const id = `${scope}:${song.id}`;
        items.push({
          id, path: `navidrome/${artistKey}/${albumKey}/${hash("sha256", id)}.${format}`, kind: "track",
          disc: song.discNumber || 1, track: song.track || index + 1,
          ids: mbid ? { mbid } : undefined,
          display: { title: song.title || "Untitled track", artist: { title: artist }, album: { title, date, poster } },
          playlists: positions && Object.hasOwn(positions, song.id) ? positions[song.id] : {},
        });
      }
      for (const [suffix, count] of skipped) {
        const line = `${artist} - ${title}: ${count} .${suffix} file${count === 1 ? "" : "s"} left out, a format rex cannot take from this addon`;
        console.warn(line);
        warnings.push(line);
      }
    }
    const next = albums.length === PAGE_SIZE ? { offset: offset + albums.length, sync } : null;
    // A rescan renames covers: the old names go after 30 days.
    if (!next) forget(["artwork:"], sync);
    return warnings.length ? { items, next, warnings } : { items, next };
  },

  open(id, { config }) {
    const { scope, endpoint } = connection(config);
    if (!id.startsWith(`${scope}:`) || id.length <= scope.length + 1) throw new Error("This track is not on the configured server");
    // Relay through the host so the authentication query stays off Plex's playback URL.
    return { url: endpoint("stream", { id: id.slice(scope.length + 1), format: "raw" }), headers: { Accept: "*/*" } };
  },

  artwork(key, { config }) {
    const cover = storage.get(`artwork:${key}`);
    if (!cover) return null;
    const { scope, endpoint } = connection(config);
    if (cover.scope !== scope) return null;
    return { url: endpoint("getCoverArt", { id: cover.id, size: 600 }) };
  },
};
