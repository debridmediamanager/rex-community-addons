const YOUTUBE_UPDATE = "Update the YouTube addon to 1.3.0 or newer: Sports Highlights lists playlists and plays videos through it";

// What rex-addons says when the YouTube addon is missing, disabled or signed out.
const UNREACHABLE = /^(the addon youtube is not installed|.+ is disabled: enable it first|sign in to )/;

// What the YouTube addon throws for a function an older version lacks, said as what to do.
async function youtube(name, ...args) {
  try {
    return await addons.call("youtube", name, ...args);
  } catch (error) {
    if (/exports no (?:playVideo|playlistVideos)\(\)/.test(error.message)) throw new Error(YOUTUBE_UPDATE);
    throw error;
  }
}

// The best picture and sound up to the YouTube addon's Highest quality plays for a title only once
// this addon has probed it so and sends that probe with it. A title without one (listed by 1.0.0
// and probed by rex-addons then, or new and not probed yet) plays as YouTube's playVideo() answered
// 1.3.0's callers, its 360p file first, which is what rex-addons probes it with. So what plays
// always matches what rex was told.
const PROBES = "probes";
const PROBES_PER_SYNC = 10;

async function probeBest(entries) {
  const known = storage.get(PROBES) ?? {};
  const probes = {};
  let probed = 0;
  for (const [id, video] of entries) {
    if (known[id]) probes[id] = known[id];
    else if (probed < PROBES_PER_SYNC) {
      probed += 1;
      try {
        const answer = await youtube("playVideo", video, { quality: "best" });
        const { format, streams } = await ffprobe(answer.url ?? answer, answer.headers ? { headers: answer.headers } : undefined);
        probes[id] = { format, streams };
      } catch (error) {
        // Not about this video, and the same for every one: the sync fails with it, and rex keeps what it has.
        if (error.message === YOUTUBE_UPDATE || UNREACHABLE.test(error.message)) throw error;
        console.warn(`${id}: ${error.message}`);
      }
    }
  }
  storage.set(PROBES, probes);
  return probes;
}

const playback = (id) => ((storage.get(PROBES) ?? {})[id] ? [{ quality: "best" }] : []);

export default {
  async items({ config }) {
    const items = new Map();
    for (const link of config.playlists) {
      const [, named, input] = /^(?:(.*?)\s*\|\s*)?(.+)$/.exec(link.trim()) ?? [];
      const list = input?.startsWith("https://") ? new URL(input).searchParams.get("list") : input;
      const playlist = await youtube("playlistVideos", list, config.count);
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
    const probes = await probeBest([...items.keys()].map((id) => [id, id]));
    return [...items.values()].map((item) => (probes[item.id] ? { ...item, media_info: probes[item.id] } : item));
  },

  open(id) {
    return youtube("playVideo", id, ...playback(id));
  },
};
