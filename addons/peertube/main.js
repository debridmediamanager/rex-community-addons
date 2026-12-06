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
    return [...items.values()];
  },

  async open(id) {
    const videoUrl = webUrl(id);
    const uuid = videoUrl?.pathname.slice(1);
    if (!VIDEO_ID.test(uuid ?? "")) throw new Error("Invalid PeerTube video id");

    const video = await getJson(new URL(`/api/v1/videos/${uuid}`, videoUrl.origin));
    if (!isRecording(video) || video.uuid !== uuid) throw new Error("This PeerTube video is no longer a public recording");

    const files = (video.files ?? [])
      .filter((file) => file.resolution?.id > 0 && file.hasVideo !== false)
      .sort((a, b) => b.resolution.id - a.resolution.id);
    for (const file of files) {
      const url = webUrl(file.fileUrl, videoUrl.origin);
      if (url) return { url: url.href };
    }
    for (const playlist of video.streamingPlaylists ?? []) {
      const url = webUrl(playlist.playlistUrl, videoUrl.origin);
      if (url) return { url: url.href };
    }
    throw new Error("This PeerTube video has no playable file or HLS stream");
  },
};
