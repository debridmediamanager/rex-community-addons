# Stremio addons

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Catalog addons such as Cinemeta supply the movies and series you see in Plex.
Stream addons supply the links that play them. You need both functions.

## Set up your catalogs

1. Open **Settings** and paste your addons' `manifest.json` URLs into **Addon links**.
   The app hides links containing account keys after you save them.
2. In **Catalogs to take**, enter the catalogs you want, such as `movie/top` and
   `series/top`. Leave the list empty to include every catalog.
3. Choose **Titles per catalog**. The default is 50. For series, the limit counts episodes.
4. Save your settings. The addon sends each title's IMDb ID to rex so Plex can name it.

This example uses Cinemeta for both catalogs. Add your stream addon link in the same list.

<img src="../../docs/images/stremio.png" width="640" alt="Cinemeta in Addon links with movie/top and series/top selected and a limit of 50">

## Choose a stream

When you press play, the addon chooses the best available stream within your limits.
It keeps using that source while it still opens.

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
