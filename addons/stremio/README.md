# Stremio addons

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Catalog addons such as Cinemeta supply the movies and series you see in Plex.
Stream addons supply the links that play them. You need both functions.

| Addon | Lists films and shows | Gives streams |
|---|---|---|
| Cinemeta | Yes | No |
| AIOMetadata | Yes | No |
| AIOStreams | Only with a catalog addon inside its own setup | Yes |

So AIOStreams or AIOMetadata alone adds nothing you can play. Put both links in **Addon links**.
If one side is missing, the addon stops with a message that says which.
AIOMetadata's **Rate Me** button is a link to a web page, so it doesn't count as a stream.

## Set up your catalogs

1. Open **Settings** and paste your addons' `manifest.json` URLs into **Addon links**.
   The app hides links containing account keys after you save them.
   Use the link you get after setting the addon up, not the one of an addon still waiting for its setup.
2. In **Catalogs to take**, enter the catalogs you want, such as `movie/top` and
   `series/top`. Leave the list empty to include every catalog.
   A catalog you gave its own type name in AIOMetadata or AIOStreams goes by that name, such as
   `Films/tmdb.top_movie`. Catalogs you hid from the home page are included.
   An empty list, such as a watchlist with nothing on it, is left out.
3. Choose **Titles per catalog**. The default is 50. For series, the limit counts episodes.
4. Save your settings. The addon sends each title's IMDb ID to rex so Plex can name it.

This example uses Cinemeta for both catalogs. Add your stream addon link in the same list.

<img src="../../docs/images/stremio.png" width="640" alt="Cinemeta in Addon links with movie/top and series/top selected and a limit of 50">

## Choose a stream

When you press play, the addon chooses the best available stream within your limits.
It keeps using that source while it still opens.

A new title shows in Plex once one of its streams opens. Some stream addons limit how often
they can be asked. AIOStreams allows 10 titles every 15 seconds by default, so 100 titles take
about three minutes. The addon waits its turn. Titles without a stream stay hidden and are
tried again later.

- **Highest resolution** and **Largest file** limit the picture size and file size.
  Set either to `0` to remove that limit.
- **Preferred audio languages** ranks streams by language. Enter language codes
  in order of preference, for example `de` followed by `en`.
- **Check video resolution and audio tracks** checks streams before playback.
  It skips streams marked above your resolution limit and checks up to eight
  candidates to find three that fit. This can slow down the first play.
- **Retry failed file streams at the next request** lets rex-addons detect a failed
  seekable stream and try another source on reconnect. If the file changes,
  you may need to restart playback.

<img src="../../docs/images/stremio-stream.png" width="640" alt="Playback settings with a 1080p limit, German preferred over English and stream checks enabled">

## Episodes and specials

Anime and series catalogs can use their own episode IDs when they provide season
and episode numbers. Regular episodes take priority. Specials fill any remaining
space under **Titles per catalog**.

When an addon such as Kitsu lists each season separately, rex uses the IMDb season
and episode numbers the addon supplies to keep each episode in the right season.

## Filters and additional pages

In **Catalog filters** enter one filter per line. For example, enter
`movie/top genre=Drama` or `movie/top search=His Girl Friday`. The catalog ID
and filter name must match the manifest. Required filters must all have values.
For addons that advertise `skip`, **Catalog pages** can request up to 20 pages.
The default is one. A repeated page with no new IDs ends the scan.

## Subtitles from your subtitle addons

The addon can also put your Stremio subtitle addons, such as OpenSubtitles v3, in rex's
subtitle picker. This is off until you turn on **Find subtitles with your subtitle addons**.

1. Add each subtitle addon's `manifest.json` link to **Addon links**.
2. Turn on **Find subtitles with your subtitle addons** and save.

Subtitles appear for any movie or episode in rex that has an IMDb or TMDB ID, whichever
source added it. You can use this addon for subtitles alone: with no catalog or stream
addons in **Addon links**, it adds no titles. With only one of those two, it still says which is missing.

- The addon asks only addons whose manifest lists `subtitles` for that type and ID prefix.
  Episodes use IMDb episode IDs such as `tt0903747:1:2`.
- With **Share video details for subtitle matching** enabled, the addon sends the video's
  hash, size and file name only to providers that declare `videoHash`,
  `videoSize` or `filename` for subtitles.
- Language names and three-letter codes, such as `eng` or `pob`, become codes like `en`
  and `pt-BR`. Subtitles outside the languages rex asks for are left out.
- Searches stop after about 5 seconds and ask at most six subtitle addons. Addons already
  known to serve subtitles are asked first. An addon that fails doesn't hide the others'
  results. If none answers, the search fails rather than reporting no subtitles.
- The addon never offers a link that contains a user name or password. It also refuses links
  to the local, streaming, resolver or archive servers you set, unless the subtitle addon
  itself runs on that server. A subtitle's ID doesn't contain its link or your addon links.
  After you change **Addon links**, search again.

## Optional playback engines

Leave the playback engine fields empty to use direct HTTP and HLS links only. **A library sync
can open a stream to probe it before you press play.** Only enable these options
for content you can access and servers you trust. A torrent engine may send
traffic to peers and trackers, share your IP address and use disk space.

- **Stremio streaming server URL** takes an HTTP(S) base URL. Torrent streams use
  the server's info hash and file index route. A missing index selects the
  largest file. The addon forwards tracker and filename selection hints.
  YouTube IDs use the server's `/yt/` route. Support depends on the engine.
- **External stream resolver URL** takes a complete HTTP(S) endpoint. It receives
  a JSON POST with `{"streams":[...]}` for up to 20 remaining descriptors such
  as NZB, RAR, ZIP, 7zip, TGZ, TAR, FTP, RTMP and magnet sources. It should return
  `{"streams":[{"url":"https://media.example/video.mkv"}]}` with seekable
  HTTP(S) files or HLS streams. The addon checks those URLs using the usual host
  permissions and quality rules. Configure any provider accounts on your resolver.
  Stream descriptors may contain private links. Keep the resolver private,
  restrict its outbound destinations and set download and unpacking limits.

Use addresses reachable from rex-addons. The host blocks loopback. A browser
player or an external app link alone cannot supply media bytes to Plex.

### Archive playback

With **Trusted archive origins** empty, the addon never asks an archive
server to download anything. To opt in, set **Archive staging URL** to
a private service and list exact source origins such as
`https://files.example`. With no staging URL, the addon uses the
configured streaming server. Many torrent servers lack reliable archive
playback. The [Linux supervisor](https://github.com/debridmediamanager/rex-addons/tree/main/native)
includes a separate libarchive service.

When ordinary playback and any external resolver have no working link, the
addon tries one single-volume ZIP, RAR, 7z, TAR or TGZ descriptor. It sends
`POST /<format>/create` with `urls` and optional `fileIdx` and
`fileMustInclude`. It reuses the returned `key` while a range request to
`/<format>/stream?key=…` works. An expired session is recreated at open.
An external resolver still receives the descriptors you enabled it to
process, independently of these origin settings. Use trusted providers and
restrict server egress. Archive URLs can contain secrets. A probe can
download and unpack a full file before playback.
