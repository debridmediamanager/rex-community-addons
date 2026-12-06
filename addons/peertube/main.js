const VIDEO_ID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function webUrl(value, base) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Ignore artwork or file URLs that can't be opened.
  }
}

function channelUrl(link) {
  const url = webUrl(link);
  const handle = url?.pathname.match(/^\/(?:c|video-channels)\/([\w.@%-]+)(?:\/videos)?\/?$/)?.[1];
  if (!handle) throw new Error("Use a PeerTube channel link, for example https://framatube.org/c/joinpeertube");
  return new URL(`/api/v1/video-channels/${handle}/videos`, url.origin);
}

async function getJson(url) {
  const response = await fetch(url.href);
  if (!response.ok) throw new Error(`${url.hostname} answered ${response.status}`);
  return response.json();
}

function isRecording(video) {
  return VIDEO_ID.test(video?.uuid ?? "") && video.privacy?.id === 1 && !video.isLive;
}

// How long one sync spends probing new videos; the rest are probed by the next sync, or by
// rex-addons through open() in the meantime.
const PROBE_BUDGET_MS = 10 * 60 * 1000;

/**
 * An HLS master playlist cut down to its best variant, with every link absolute. rex converts
 * an HLS title through FFmpeg, which takes the master's first variant it reads (240p on most
 * PeerTube servers), so the master is never handed over whole.
 */
function bestVariant(text, base) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") return undefined;
  const kept = [];
  let best;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const uri = webUrl(lines[i + 1], base)?.href;
      i += 1;
      if (!uri) continue;
      const [, width = 0, height = 0] = /RESOLUTION=(\d+)x(\d+)/.exec(line) ?? [];
      const pixels = Number(width) * Number(height);
      const bandwidth = Number(/BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0);
      if (!best || pixels > best.pixels || (pixels === best.pixels && bandwidth > best.bandwidth)) {
        best = { line, uri, pixels, bandwidth };
      }
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const uri = /URI="([^"]*)"/.exec(line)?.[1];
      if (uri === undefined) {
        kept.push(line);
        continue;
      }
      const absolute = webUrl(uri, base)?.href;
      if (absolute) kept.push(line.replace(/URI="[^"]*"/, `URI="${absolute}"`));
    } else if (/^#EXT-X-(VERSION|INDEPENDENT-SEGMENTS)\b/.test(line)) {
      kept.push(line);
    }
  }
  if (!best) return undefined;
  return { playlist: ["#EXTM3U", ...kept, best.line, best.uri, ""].join("\n") };
}

/**
 * Where a video plays from: its largest file with both picture and sound (a web video, or the
 * fragmented MP4 behind an HLS rendition, which seeks by its sidx), else, for a video whose
 * sound PeerTube keeps apart, its HLS master cut down to the best variant.
 */
async function playable(id) {
  const videoUrl = webUrl(id);
  const uuid = videoUrl?.pathname.slice(1);
  if (!VIDEO_ID.test(uuid ?? "")) throw new Error("Invalid PeerTube video id");

  const video = await getJson(new URL(`/api/v1/videos/${uuid}`, videoUrl.origin));
  if (!isRecording(video) || video.uuid !== uuid) throw new Error("This PeerTube video is no longer a public recording");

  const playlists = Array.isArray(video.streamingPlaylists) ? video.streamingPlaylists : [];
  const files = [...(video.files ?? []), ...playlists.flatMap((playlist) => playlist.files ?? [])]
    .filter((file) => file.resolution?.id > 0 && file.hasVideo !== false && file.hasAudio !== false)
    .sort((a, b) => b.resolution.id - a.resolution.id);
  for (const file of files) {
    const url = webUrl(file.fileUrl, videoUrl.origin);
    if (url) return { url: url.href };
  }
  for (const playlist of playlists) {
    const url = webUrl(playlist.playlistUrl, videoUrl.origin);
    if (!url) continue;
    const response = await fetch(url.href);
    if (!response.ok) throw new Error(`${url.hostname} answered ${response.status}`);
    const cut = bestVariant(await response.text(), response.url || url.href);
    if (cut) return cut;
  }
  throw new Error("This PeerTube video has no playable file or HLS stream");
}

async function channelVideos(url, limit) {
  const videos = [];
  const seen = new Set();
  const count = Math.min(50, limit);
  for (let start = 0; videos.length < limit; start += count) {
    const pageUrl = new URL(`${url.href}?start=${start}&count=${count}&sort=-publishedAt`);
    const page = await getJson(pageUrl);
    if (!Array.isArray(page?.data) || !Number.isInteger(page.total) || page.total < 0) {
      throw new Error(`${url.hostname} returned an invalid PeerTube video list`);
    }
    for (const video of page.data) {
      if (!isRecording(video) || seen.has(video.uuid)) continue;
      seen.add(video.uuid);
      videos.push(video);
      if (videos.length === limit) break;
    }
    if (page.data.length < count || start + count >= page.total) break;
  }
  return videos.reverse();
}

export default {
  async items({ config }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new Error("Latest videos per channel must be a whole number between 1 and 200");
    }

    const items = new Map();
    const channels = new Map(config.channels.map((link) => {
      const url = channelUrl(link);
      return [url.href, url];
    }));
    for (const url of channels.values()) {
      for (const video of await channelVideos(url, limit)) {
        const channel = video.channel ?? {};
        const origin = webUrl(video.url)?.origin ?? url.origin;
        const id = `${origin}/${video.uuid}`;
        if (items.has(id)) continue;

        const channelKey = hash("sha256", webUrl(channel.url)?.href ?? `${url.origin}${url.pathname}`);
        const title = channel.displayName || channel.name || url.hostname;
        const avatar = channel.avatars?.find((image) => image.width >= 120) ?? channel.avatar;
        const poster = webUrl(avatar?.fileUrl ?? avatar?.path, origin)?.href;
        const date = video.publishedAt?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
        const season = date ? Number(date.slice(0, 4)) : 1;

        // Keep episode numbers when older videos roll out of the selected range.
        const sequenceKey = `episodes:${channelKey}:${season}`;
        const numberKey = `episode:${id}`;
        let episode = storage.get(numberKey);
        if (episode === undefined) {
          episode = (storage.get(sequenceKey) ?? 0) + 1;
          storage.set(sequenceKey, episode);
          storage.set(numberKey, episode);
        }

        items.set(id, {
          id,
          path: `peertube/${channelKey}/${video.uuid}.mp4`,
          kind: "episode",
          name: channelKey,
          release: `peertube:${channelKey}:${season}`,
          season,
          episode,
          display: {
            title: video.name || "Untitled video",
            summary: video.description || undefined,
            date,
            thumb: webUrl(video.thumbnailPath, url.origin)?.href,
            show: { title, poster },
          },
        });
      }
    }
    if (!items.size) throw new Error("The configured PeerTube channels have no public recordings");

    // Probe what open() plays and send it along: rex-addons keeps a probe it made itself for
    // good, so titles probed by version 1.0.0 (an HLS master, shown and played at 240p) only
    // change when the item carries a probe of its own.
    const started = Date.now();
    let probing = true;
    for (const item of items.values()) {
      const key = `probe:${item.id}`;
      let probe = storage.get(key);
      if (!probe && probing && Date.now() - started < PROBE_BUDGET_MS) {
        try {
          const target = await playable(item.id);
          probe = await ffprobe(target.url ?? target);
          storage.set(key, probe);
        } catch (error) {
          // Without --ffprobe every probe fails alike: rex-addons then has none to make either.
          if (/not available/.test(error.message)) probing = false;
          else console.warn(`${item.id}: probe failed: ${error.message}`);
        }
      }
      if (probe) item.media_info = probe;
    }
    for (const key of storage.keys("probe:")) {
      if (!items.has(key.slice("probe:".length))) storage.delete(key);
    }
    return [...items.values()];
  },

  open(id) {
    return playable(id);
  },
};
