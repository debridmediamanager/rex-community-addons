# Community addons for rex

Turn a list into a Plex collection, listen to podcasts in Plexamp or watch live TV in Plex.
These addons run in [rex for Android](https://notes.debridmediamanager.com/rex/android/),
[zurg+rex](https://notes.debridmediamanager.com/zurg/guides/android/) and
[rex-addons on a computer](https://github.com/debridmediamanager/rex-addons#running-it-yourself).

## Add this repository

1. On Android, open **Addons**. Under **Add a repository**, paste this address and press **Add**.

   ```text
   https://github.com/debridmediamanager/rex-community-addons
   ```

2. Under **Repositories**, select **Addons** next to this repository. Choose **Install** under the addon you want and review the websites it can reach.
3. Open the addon's **Settings** and follow its setup guide below.

On a computer, follow the [rex-addons installation steps](https://github.com/debridmediamanager/rex-addons#running-it-yourself).
Use the folder name as the addon ID, for example `watchlists` for Watchlist Sync.
Open `http://127.0.0.1:32410/` on that computer to change settings.

<details>
<summary>Already installed an addon from rex-addons?</summary>

It keeps working. Add this repository and install the offered update to keep your settings,
sign-in and titles. If you only see **Installed**, update the app and check again. You can also remove the old addon and install it from here.

</details>

## Addons in this repository

[Collections](#collections) · [Video](#video) · [Live TV and radio](#live-tv-and-radio) · [Music and audio](#music-and-audio) · [Subtitles and extras](#subtitles-and-extras)

Select an addon name to browse its files or **Setup** to read its guide.
For a first addon that needs no account, try [Podcasts](addons/podcasts/README.md).

### Collections

These addons organize movies and shows you already have in rex. They need rex-addons 0.11
or later and a version of rex with the [collections API](https://github.com/debridmediamanager/rex/blob/main/docs/feed-api.md#collections-from-separate-sources).

| Addon | What appears in Plex | Guide |
| --- | --- | --- |
| <a name="watchlist-sync"></a>[Watchlist Sync](addons/watchlists/) | A collection for each MDBList, Trakt or Simkl list, in list order | [Setup](addons/watchlists/README.md) |
| <a name="regional-discovery"></a>[Regional Discovery](addons/regional-discovery/) | Popular, recent and free-to-watch titles in your countries | [Setup](addons/regional-discovery/README.md) |
| <a name="anime-and-asian-drama"></a>[Anime and Asian Drama](addons/anime-drama/) | Anime airing this week and dramas grouped by language | [Setup](addons/anime-drama/README.md) |

### Video

| Addon | What appears in Plex | Guide |
| --- | --- | --- |
| <a name="immich-home-videos"></a>[Immich Home Videos](addons/immich/) | A show for each selected Immich album | [Setup](addons/immich/README.md) |
| <a name="jellyfin"></a>[Jellyfin](addons/jellyfin/) | Movies and shows streamed from your Jellyfin server | [Setup](addons/jellyfin/README.md) |
| <a name="mediathekviewweb"></a>[MediathekViewWeb](addons/mediathekviewweb/) | New episodes from German-language public broadcasters | [Setup](addons/mediathekviewweb/README.md) |
| <a name="nasa-video-library"></a>[NASA Video Library](addons/nasa/) | Footage and documentaries grouped by mission or topic | [Setup](addons/nasa/README.md) |
| <a name="peertube"></a>[PeerTube](addons/peertube/) | A show for each public channel, with one season per year | [Setup](addons/peertube/README.md) |
| <a name="stremio-addons"></a>[Stremio addons](addons/stremio/) | Movies and series from your catalogs, played through your stream addons | [Setup](addons/stremio/README.md) |
| <a name="youtube"></a>[YouTube](addons/youtube/) | Liked videos, Watch later and playlists you follow by link | [Setup](addons/youtube/README.md) · [Player check](#check-the-youtube-player) |

### Live TV and radio

| Addon | What appears in Plex Live TV | Guide |
| --- | --- | --- |
| <a name="internet-radio"></a>[Internet Radio](addons/radio/) | Radio Browser stations by name, language or country | [Setup](addons/radio/README.md) |
| <a name="iptv"></a>[IPTV](addons/iptv/) | Channels from M3U playlists or Stremio, with an optional XMLTV guide | [Setup](addons/iptv/README.md) |

### Music and audio

| Addon | What appears in Plex and Plexamp | Guide |
| --- | --- | --- |
| <a name="audiobookshelf"></a>[Audiobookshelf](addons/audiobookshelf/) | Audiobooks with their covers and tracks in order | [Setup](addons/audiobookshelf/README.md) |
| <a name="librivox"></a>[LibriVox](addons/librivox/) | Public-domain audiobooks with one track per chapter | [Setup](addons/librivox/README.md) |
| <a name="live-music-archive"></a>[Live Music Archive](addons/live-music-archive/) | Concert albums in setlist order from the Internet Archive | [Setup](addons/live-music-archive/README.md) |
| <a name="navidrome--opensubsonic"></a>[Navidrome / OpenSubsonic](addons/navidrome/) | Music and playlists from your own server | [Setup](addons/navidrome/README.md) |
| <a name="podcasts"></a>[Podcasts](addons/podcasts/) | An album for each public RSS feed, newest episode first | [Setup](addons/podcasts/README.md) |
| <a name="spotify"></a>[Spotify](addons/spotify/) | Liked Songs, playlists and saved albums, with audio from YouTube | [Setup](addons/spotify/README.md) |

### Subtitles and extras

| Addon | What appears in Plex | Guide |
| --- | --- | --- |
| <a name="libretranslate-subtitles"></a>[LibreTranslate Subtitles](addons/libretranslate/) | Translations of existing subtitles using your own server | [Setup](addons/libretranslate/README.md) |
| <a name="sports-highlights"></a>[Sports Highlights](addons/sports-highlights/) | Highlights from team and league playlists on YouTube | [Setup](addons/sports-highlights/README.md) |
| <a name="subtitle-finder"></a>[Subtitle Finder](addons/subtitle-finder/) | SubDL and SubSource matches in the subtitle picker | [Setup](addons/subtitle-finder/README.md) |
| <a name="trailers-and-recaps"></a>[Trailers and Recaps](addons/trailers-recaps/) | YouTube trailers and season recaps under Extras | [Setup](addons/trailers-recaps/README.md) |

## Check the YouTube player

If playlists still sync but YouTube videos or Spotify tracks stop playing, check whether
the addon can still build stream links with YouTube's current TV player. From the root
of this repository, with `rex-addons` on your PATH, run

```sh
python3 tests/check-youtube-player.py
```

The [player check](addons/youtube/README.md#check-the-current-player) runs without signing in.
If both samples pass, try playing the affected video or track while signed in to verify playback.

## Writing addons

How addons work, and the `types/` folder these use (a copy of rex-addons' own):
[writing addons](https://github.com/debridmediamanager/rex-addons/blob/main/docs/writing-addons.md).

## License

MIT
