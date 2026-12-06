export default {
  async items({ config }) {
    const items = new Map();
    for (const link of config.playlists) {
      const [, named, input] = /^(?:(.*?)\s*\|\s*)?(.+)$/.exec(link.trim()) ?? [];
      const list = input?.startsWith("https://") ? new URL(input).searchParams.get("list") : input;
      const playlist = await addons.call("youtube", "playlistVideos", list, config.count);
      const title = named || playlist.title;
      for (const video of playlist.videos) {
        if (!/^[\w-]{11}$/.test(video.id ?? "") || !video.title) continue;
        if (items.has(video.id)) {
          const item = items.get(video.id);
          if (!item.collections.includes(title)) item.collections.push(title);
          continue;
        }
        items.set(video.id, { id: video.id, kind: "movie", path: `sports-highlights/${video.id}.mp4`, name: video.title,
          display: { title: video.title, thumb: video.thumb }, collections: [title] });
      }
    }
    return [...items.values()];
  },

  open(id) {
    return addons.call("youtube", "playVideo", id);
  },
};
