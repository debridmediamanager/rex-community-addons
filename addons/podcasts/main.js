// XML's five, and the HTML ones show notes use most (inside CDATA, HTML's are not decoded by XML).
const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", bull: "\u2022", middot: "\u00b7",
  lsquo: "\u2018", rsquo: "\u2019", sbquo: "\u201a", ldquo: "\u201c", rdquo: "\u201d", bdquo: "\u201e",
  laquo: "\u00ab", raquo: "\u00bb", lsaquo: "\u2039", rsaquo: "\u203a", prime: "\u2032", Prime: "\u2033",
  copy: "\u00a9", reg: "\u00ae", trade: "\u2122", deg: "\u00b0", times: "\u00d7", divide: "\u00f7",
  plusmn: "\u00b1", frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be", micro: "\u00b5", para: "\u00b6",
  sect: "\u00a7", euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2", iexcl: "\u00a1",
  iquest: "\u00bf", shy: "", zwj: "\u200d", zwnj: "\u200c", ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009",
  rarr: "\u2192", larr: "\u2190", uarr: "\u2191", darr: "\u2193", harr: "\u2194", hearts: "\u2665",
  szlig: "\u00df", aelig: "\u00e6", AElig: "\u00c6", oslash: "\u00f8", Oslash: "\u00d8", aring: "\u00e5",
  Aring: "\u00c5", ccedil: "\u00e7", Ccedil: "\u00c7", ntilde: "\u00f1", Ntilde: "\u00d1", eth: "\u00f0",
  thorn: "\u00fe",
};
// Accented letters: &eacute; &Uuml; and the like.
const ACCENTS = { acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", tilde: "\u0303" };
const AUDIO_TYPES = new Map([
  ["audio/mpeg", "mp3"], ["audio/mp3", "mp3"],
  ["audio/mp4", "m4a"], ["audio/m4a", "m4a"], ["audio/x-m4a", "m4a"], ["audio/aac", "aac"],
  ["audio/ogg", "ogg"], ["application/ogg", "ogg"], ["audio/opus", "ogg"],
  ["audio/wav", "wav"], ["audio/x-wav", "wav"], ["audio/flac", "flac"],
]);

function unescape(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi, (entity, name) => {
    if (name[0] !== "#") {
      if (Object.hasOwn(ENTITIES, name)) return ENTITIES[name];
      const [, letter, mark] = /^([a-zA-Z])(acute|grave|circ|uml|tilde)$/.exec(name) ?? [];
      return letter ? (letter + ACCENTS[mark]).normalize("NFC") : entity;
    }
    const number = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    if (number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)) {
      return String.fromCodePoint(number);
    }
    return entity;
  });
}

function summary(text) {
  return unescape((text ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 4000) || undefined;
}

function webUrl(value, base) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Ignore artwork or enclosure URLs that can't be opened.
  }
}

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map(([, name, double, single]) => [name, unescape(double ?? single)]));
}

function readFeed(xml) {
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/?[\w:.-]+(?:"[^"]*"|'[^']*'|[^<>"'])*>|[^<]+/gy;
  const channelFields = new Set(["title", "description", "itunes:author"]);
  const episodeFields = new Set(["title", "guid", "pubDate", "description"]);
  const feed = { episodes: [] };
  const stack = [];
  const invalid = () => new Error("Expected a complete RSS 2.0 podcast feed");
  let hasChannel = false;
  let episode;

  function close(name) {
    const frame = stack.pop();
    if (frame?.name !== name) throw invalid();
    const value = frame.text?.trim();
    if (value) {
      if (stack.length === 2) feed[name] ??= value;
      if (stack.length === 3 && stack[2].name === "item") episode[name] ??= value;
      if (stack.length === 3 && stack[2].name === "image") feed.image ??= value;
    }
    if (name === "item" && stack.length === 2) {
      feed.episodes.push(episode);
      episode = undefined;
    }
  }

  for (let offset = 0; offset < xml.length; offset = token.lastIndex) {
    const match = token.exec(xml);
    if (!match) throw invalid();
    const [part] = match;
    if (part.startsWith("<?") || part.startsWith("<!--")) continue;

    if (part.startsWith("<![CDATA[") || part[0] !== "<") {
      const frame = stack.at(-1);
      if (frame?.text !== undefined) {
        frame.text += part.startsWith("<![CDATA[") ? part.slice(9, -3) : unescape(part);
      }
      continue;
    }

    const [, name] = part.match(/^<\/?([\w:.-]+)/);
    if (part.startsWith("</")) {
      close(name);
      continue;
    }
    const depth = stack.length;
    if (depth === 0 && (name !== "rss" || hasChannel)) throw invalid();
    if (depth === 1 && name === "channel") hasChannel = true;
    const inChannel = stack[1]?.name === "channel";
    const inEpisode = inChannel && stack[2]?.name === "item";
    if (depth === 2 && inChannel && name === "item") episode = { enclosures: [] };
    if (depth === 2 && inChannel && name === "itunes:image") feed.cover ??= attributes(part).href;
    if (depth === 3 && inEpisode && name === "enclosure") episode.enclosures.push(attributes(part));

    const capture = (depth === 2 && inChannel && channelFields.has(name)) ||
      (depth === 3 && inEpisode && episodeFields.has(name)) ||
      (depth === 3 && inChannel && stack[2].name === "image" && name === "url");
    stack.push({ name, text: capture ? "" : undefined });
    if (part.endsWith("/>")) close(name);
  }
  if (stack.length || !hasChannel) throw invalid();
  return feed;
}

function audioFile(enclosures, base) {
  for (const enclosure of enclosures) {
    const url = webUrl(enclosure.url, base);
    if (!url) continue;
    const type = enclosure.type?.split(";")[0].trim().toLowerCase();
    const extension = url.pathname.toLowerCase().split(".").at(-1);
    const inferred = extension === "opus" || extension === "oga" ? "ogg" : extension;
    const format = AUDIO_TYPES.get(type) ??
      ((!type || type === "application/octet-stream") && ["mp3", "m4a", "aac", "ogg", "wav", "flac"].includes(inferred) ? inferred : undefined);
    if (format) return { url: url.href, format };
  }
}

export default {
  async items({ config, last_sync }) {
    const limit = config.count;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new Error("Latest episodes per podcast must be a whole number between 1 and 200");
    }

    const links = {};
    const items = [];
    const feeds = new Set(config.feeds.map((link) => {
      const url = webUrl(link);
      if (!url) throw new Error("Use an HTTP or HTTPS link to a public podcast RSS feed");
      return `${url.origin}${url.pathname}${url.search}`;
    }));
    for (const url of feeds) {
      const hostname = new URL(url).hostname;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${hostname} answered ${response.status}`);
      let feed;
      try {
        feed = readFeed(await response.text());
      } catch (error) {
        throw new Error(`${hostname}: ${error.message}`);
      }
      const base = response.url || url;
      const key = hash("sha256", url);
      const title = feed.title || hostname;
      const author = feed["itunes:author"] || title;
      const poster = webUrl(feed.cover, base)?.href ?? webUrl(feed.image, base)?.href;
      const album = { title, poster, summary: summary(feed.description) };
      const artist = { title: author, poster };
      const episodes = feed.episodes.map((episode) => ({ ...episode, time: Date.parse(episode.pubDate) }))
        .sort((a, b) => (Number.isFinite(b.time) ? b.time : -Infinity) - (Number.isFinite(a.time) ? a.time : -Infinity));
      let track = 0;
      for (const episode of episodes) {
        const audio = audioFile(episode.enclosures, base);
        if (!audio) continue;
        const id = `pod-${hash("sha256", `${key}\n${episode.guid || audio.url}`)}`;
        if (Object.hasOwn(links, id)) continue;

        links[id] = audio.url;
        track += 1;
        items.push({
          id,
          path: `podcasts/${hash("sha256", author)}/${key}/${id}.${audio.format}`,
          kind: "track",
          track,
          display: {
            title: episode.title || "Untitled episode",
            date: Number.isFinite(episode.time) ? new Date(episode.time).toISOString().slice(0, 10) : undefined,
            summary: summary(episode.description),
            artist,
            album,
          },
        });
        if (track === limit) break;
      }
      if (!track) throw new Error(`${hostname}: the feed has no supported audio enclosures`);
    }

    // Keep playback links from the last successful sync if rex refuses the new snapshot.
    const previous = storage.get("playback");
    storage.set("playback", {
      since: last_sync,
      current: links,
      previous: previous?.since === last_sync ? previous?.previous : previous?.current,
    });
    return items;
  },

  open(id) {
    const playback = storage.get("playback");
    const url = playback?.current[id] ?? playback?.previous?.[id];
    if (!url) throw new Error("This episode is no longer in the podcast's feed");
    return { url };
  },
};
