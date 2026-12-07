# rex-community-addons

More addons for [rex-addons](https://github.com/debridmediamanager/rex-addons), which brings things
into [rex](https://rex.debridmediamanager.com) and so into every Plex app. They run wherever
rex-addons runs: [rex for Android](https://notes.debridmediamanager.com/rex/android/),
[zurg+rex](https://notes.debridmediamanager.com/zurg/guides/android/), or beside rex on a computer.

## Add this repository

In the app, under **Addons**, add the repository `github.com/debridmediamanager/rex-community-addons`,
then install the addons you want from its list.

These addons used to be in rex-addons. If you installed one from there, it keeps working. Add this
repository and it shows an update; installing that moves the addon here, with your settings, sign-in
and titles kept. If it shows as Installed with no update, the app is too old to move it: update the
app, or remove the addon and install it from here.

## Addons in this repository

| Addon | What it brings |
|---|---|
| Stremio addons | Films and series from your Stremio addons' catalogs, played from your stream addons' links |
| YouTube | Your YouTube playlists (Liked videos, Watch later, your own) and any playlist you link, each a playlist in Plex, played from YouTube up to 1080p |
| Spotify | Your Spotify library (Liked Songs, your playlists, saved albums) as music in Plexamp and the Plex apps, each song played as its recording on YouTube |
| PeerTube | Public channel videos as shows in a PeerTube library in Plex |
| Podcasts | Public audio RSS feeds as albums in a Podcasts library in Plex and Plexamp |
| Internet Radio | Audio-only HLS radio stations from Radio Browser in Plex Live TV |
| LibriVox | Public-domain audiobooks as albums with chapters in order |
| Live Music Archive | Concert recordings as albums in Plex and Plexamp |
| IPTV | Your live HLS M3U playlist and XMLTV guide in Plex Live TV |
| Navidrome / OpenSubsonic | Your self-hosted music and playlists in Plex and Plexamp |
| Immich Home Videos | Videos from selected Immich albums as shows in Plex |
| MediathekViewWeb | Current episodes of the public-broadcaster shows you follow |
| Audiobookshelf | Your books and covers in Plex and Plexamp |
| Jellyfin | Movies and series from your Jellyfin libraries, played directly from that server |
| LibreTranslate Subtitles | Translate an existing subtitle through your LibreTranslate server |
| NASA Video Library | NASA footage and documentaries grouped by mission or topic |
| Watchlist Sync | Follow Trakt, MDBList and Simkl lists as Plex collections |
| Regional Discovery | Popular, recent and free titles available in your country |
| Anime and Asian Drama | Airing anime and drama collections in the languages you choose |
| Trailers and Recaps | Official YouTube extras for selected movies and shows |
| Sports Highlights | Highlights from the team and league playlists you follow |
| Subtitle Finder | Search SubDL and SubSource for your release |

## Stremio addons

Set **Preferred audio languages** to rank streams by language. **Check video resolution and audio
tracks** probes candidates when first choosing a source: streams labelled above **Highest
resolution** are skipped, and it keeps probing (up to eight) until three fit. The chosen source stays
pinned while it can still open on subsequent requests.
Enable **Retry failed file streams at the next request** to let the add-on host see failures on
seekable files and try another source on reconnect. A different file can require restarting playback.
Anime and series catalogs can use their own episode IDs and include specials when they supply
season and episode numbers. Specials only fill what **Titles per catalog** leaves after every
series' regular episodes. An anime addon that lists each season as its own entry (Kitsu) is placed
by the IMDb season and episode it gives, so each season keeps its own episodes.

Paste your Stremio addons' manifest links in the addon's settings: catalog addons (such as
Cinemeta) give the films and series, stream addons give what plays. Each title goes to rex with its
IMDb id, so Plex names it, and plays from the best stream your stream addons give at that moment.
Settings choose the catalogs, how many titles each, the highest resolution and the largest file.
Links that carry account keys are hidden in the app once saved.

## YouTube

Sign in, and your Liked videos, Watch later and your own playlists show up in a library called
YouTube: each channel is a show, each video one of its episodes with YouTube's title, date and
picture. Each YouTube playlist is a playlist in Plex, in YouTube's order. A video in several
playlists is there once. Links to anyone's public or unlisted playlists go in the settings, as do
how many videos to take from each playlist (the first ones in its order, which for Liked videos
are the newest; 200 by default) and which of yours to take.

- **Signing in is required.** The app shows a code; enter it at google.com/device on your phone.
  It is YouTube's TV sign-in, and the addon talks to YouTube as YouTube's TV app does. Signing out
  in the app revokes it.
- **Up to 1080p.** A video plays from YouTube's H.264 picture and AAC sound, which every Plex app
  plays; YouTube keeps them as two files, and rex joins them as it plays without converting
  either, so rex needs FFmpeg ([rex's setup](https://github.com/debridmediamanager/rex/blob/main/docs/setup.md#transcoding)).
  The highest quality is a setting: 1080 (the default), 720, 480 or 360. At 360, and for a video
  without that pair, it plays YouTube's 360p MP4 as it is. Changing the setting checks every video
  again, a sync's worth at a time.
- **Nothing is downloaded.** rex reads the files from YouTube when you press play. To make YouTube's
  links work, the addon fetches YouTube's player script (about 2.5 MB) when YouTube changes it and
  keeps the small part of it that unlocks a link. Each video is checked once (one request to
  YouTube for its files, then up to a few hundred KB of them) before it shows; a sync checks up to
  30, an hour apart, so a long list fills in over a few hours. Playlists are read again every six
  hours.
- **Limits:** private, deleted, members-only and live videos are left out. No descriptions: YouTube's
  TV app is not given them. A video's links last six hours, so each play asks YouTube for fresh ones.

## Spotify

Your Spotify library becomes music in Plexamp and every Plex app, in a music library called
Spotify: Liked Songs, your playlists (and those you follow) and your saved albums, each song
with Spotify's title, album, artist, track number, release date and cover, under its album and its
album's artist. Each Spotify playlist, and Liked Songs, is a playlist in Plex in Spotify's order. A
song in several playlists is there once.

- **The sound comes from YouTube.** Spotify doesn't let apps like this one play its music, so each
  song plays as its recording on YouTube, through the YouTube addon: YouTube Music's own recording
  of it where YouTube has one, else an upload of it at the same length. Now and
  then that is another version than Spotify's (another master, a single edit, an upload with a few
  seconds more), and a song YouTube has no recording of at its length is left out. On a library of
  38 songs we checked, 36 were found, 24 of them YouTube Music's own recordings. Plex apps play the
  sound as it is (AAC, about 128 kbit/s); nothing is downloaded until you play it.
- **The YouTube addon is needed, signed in.** The Spotify addon asks it to find each song and to
  play it, with its YouTube sign-in. Install it and sign in first; the app says when it isn't ready.
- **Signing in:** press Sign in to Spotify, then enter the code the app shows at spotify.com/pair,
  on any phone or computer. No password is typed on the TV, and the addon only reads your
  library. Updating from version 1 asks you to sign in this way once; your music stays.
- **A few songs at a time.** A song is looked for on YouTube once, before it shows: a sync looks for
  30 (a setting), an hour apart, so a big library fills in over a day or two. A song YouTube has
  none of is looked for again a week later. Playlists are read again when Spotify says they changed.
- **Limits:** no podcasts and no local files; artists are shown by Spotify's names and pictures,
  not Plex's, so there are no artist bios or similar artists; a song shows
  under its album's first artist; lyrics aren't brought. Playlists you follow that went private are
  left out.

## PeerTube

Paste public channel links in **PeerTube channel links**, for example
`https://framatube.org/c/joinpeertube`. Each channel becomes a show, with one season per
publication year. The addon includes the latest 25 recordings per channel by default. Change
**Latest videos per channel** to keep up to 200. Videos stream from their PeerTube server, from
the largest file that has both picture and sound, which Plex apps play as it is. A video whose
server keeps its sound apart plays as HLS at its best resolution, which needs FFmpeg on the rex
server.

## Podcasts

Paste the publisher's public audio RSS feed in **Podcast RSS feed links**, for example
`https://feed.syntax.fm/rss`. Each podcast becomes an album, ordered newest episode first, in
the **Podcasts** music library. Plex and Plexamp stream the episode audio from the links in the
feed. **Latest episodes per podcast** defaults to 25 and can be set as high as 200.

The addon reads RSS feeds with MP3, M4A, AAC, Ogg, WAV or FLAC audio enclosures. A feed over
8 MB is read from its start and its end, where its newest episodes are, if its server answers
`Range` requests, as podcast hosts do. A feed that fails to load keeps the episodes it had,
and the app says which feed failed; the others still update.

## Internet Radio

Use the country code, language or station name settings to find stations in Radio Browser. For
example, enter `Power POP` as a station name. You can tune to the imported stations in Plex Live TV.
It takes audio-only HLS streams at their highest bitrate, lists a station once when Radio Browser
has it under two links to the same stream, and each station keeps its channel number across syncs.
A station whose link isn't an audio-only HLS stream is left out, and when none plays the app says
why for the first few. Playback uses FFmpeg on the rex server.

## LibriVox

Choose a title, author, genre or language, or leave these blank for recent recordings. LibriVox
finds an author by last name only (`Austen`) and a title without its leading article
(`Time Machine`); when nothing matches, the addon says so in the app and keeps what it had. A book
appears as an album in the **LibriVox** music library, with its cover and chapters in order.
The maximum number of books defaults to five.

## Live Music Archive

Enter artists to follow or paste specific concert links from the Internet Archive's Live Music
Archive collection. Concerts appear as albums in **Live Music Archive**, with the show date and
tracks in set order. An artist's latest concerts are different shows: of the several recordings
the Archive often has of one night, the addon takes one with audio and keeps it. A concert the
Archive no longer has is left out, with a note in the app, and the others still sync. The addon
streams the Archive's MP3 files when available, or FLAC files when the recording offers those
instead.

## IPTV

Enter an extended M3U playlist URL and, optionally, an XMLTV URL. The playlist can use relative
stream links. When the XMLTV guide and the M3U use the same channel IDs, the programmes appear in
Plex Live TV. Enter a group to import only those channels. A private playlist, guide or stream
host needs its address and port in **Local server address**. Use an XML guide that the URL serves
as XML, including with HTTP compression. A downloadable `.gz` archive isn't read: the channels then
sync without a guide and the app says why. A guide that fails to load keeps each channel's
programmes from the last sync that read it, for the next two days, and is tried again an hour later.

Live playback uses FFmpeg on the rex server, at the best quality each stream offers. Only HLS
streams play: an entry that is a radio stream or MPEG-TS is left out with a note, without being
downloaded, and when no channel plays the app says why for the first few. A stream that
stops answering leaves the lineup at the next sync, and is deleted in rex rather than kept in its
trash (rex-addons from 2026-12-06 on). Channels use their M3U numbers when supplied,
with unnumbered channels starting at 500 by default.

Choose **Owncast Directory** under **Channel source** to browse the directory's public live streams.
You can filter by an Owncast tag such as `music` or `streaming`. The directory provides a live
lineup, so stations appear as they go online and leave when the lineup changes.

Use **Additional M3U playlists** and **Additional XMLTV guides** to combine lineups. Streams that
share a `tvg-id` become backups for the same channel. **Stremio Live TV manifest URLs** accepts a
configured Stremio TV add-on link, with a choice of TV catalog IDs and native EPG support. TheSportsDB
channel matches add sports fixtures when the existing guide leaves that time open.
Use **Channel group or tag** to filter on a Stremio catalog name or genre before applying the
channel limit. **Stremio channel name contains** filters by name before rex checks the streams.
When one playlist or Stremio manifest can't be read, its channels from the last sync stay in Live
TV, a warning names it by its setting and server, and the addon tries again in an hour. A channel
whose backup stream played is not reported. A catalog's channel logo given as a relative path is
left out, so it never resolves against a manifest link that carries a token.

For PenguPlay, enable Live TV in its setup and add the configured manifest link. Enter
`pp-live-channels` under **Stremio TV catalog IDs** to import the channel guide. If a stream
redirects to a numeric IP address, enter that server's address and port in **Local server address**.

## Navidrome / OpenSubsonic

Enter your music server's URL and either an OpenSubsonic API key or your username and password.
Your albums, original audio and playlists appear in the **Navidrome** music library. Playlist
order follows the source. Album covers from the server need a rex-addons build with the authenticated
artwork relay. On older builds, Plex can still look up covers for releases with MusicBrainz IDs.
Switching between a password and an API key, or to a new address for the same server, keeps your
tracks and their history. WMA and MKA files
need rex-addons from 2026-12-06 on; a format rex can't take is left out, and the addon's warnings
say which.

## Immich Home Videos

Enter your Immich URL, an API key with `album.read`, `asset.read`, `asset.view` and `asset.download`,
and the names or IDs of the albums you want. With `asset.download`, videos play from their original
files; without it, from the copies Immich converts for its own players, often 720p. A video keeps
the file it was first imported with: a key given `asset.download` later plays originals for new
videos only, and a key that loses it can't play the videos imported with it, which the addon's
warnings and the error on play say. Each album becomes a show with its videos grouped by recording year.
The first import numbers videos in date order. Subsequent imports keep the existing episode numbers.
Album covers use the authenticated artwork relay when the host provides it. A new address for the
same server keeps your videos and their history.

## MediathekViewWeb

Follow topics such as `ARD: tagesschau` or `ZDF: Terra X` in the **Mediatheken** library. Include the
broadcaster to narrow the match. When a broadcaster has a show of exactly the name you enter, only
that show is followed, not others whose names contain it (Terra X, not Terra Xplore). The addon
streams the episodes that the broadcaster currently lists through MediathekViewWeb, in their best
quality, dated in German time. Each year's episodes are numbered in the order they aired, and an
episode keeps its number for good: one the broadcaster takes down takes its number with it, and an
older one found later gets the next free number. A broadcast listed again with audio description,
subtitles or sign language appears once. Trailers the broadcaster files under the show stay listed.
Availability follows the broadcaster's window and region.

## Audiobookshelf

Enter the server URL and an API key. Choose exact book library names or IDs, or leave the list
empty to import every accessible book library. Each book becomes an album, with its audio files in
the source's track order. A single M4B stays one seekable track. WMA and MKA files need rex-addons
from 2026-12-06 on. Enable **Store track progress**
in the library's advanced settings to save your place. Covers use the authenticated artwork relay
when the host provides it. A new address for the same server keeps your books and their progress.

## Jellyfin

Enter the server URL and an API key. Choose library names or IDs, or leave the list empty to import
movies and episodes from the server's libraries. In Plex, open **Jellyfin Movies** or **Jellyfin
Shows**. Rex reads the media bytes from Jellyfin when you play. Plex manages viewing progress for
the imported titles. Films in collections are imported too. A title Jellyfin has in several
versions arrives as one title with each version, when it has TMDB or IMDb ids (otherwise only its
first, and the addon's warnings say so); a file holding
several episodes is placed on its first. A film split into several files plays its first file only.
A new address for the same server keeps your titles and their history.

## LibreTranslate Subtitles

Enter a LibreTranslate server URL and its API key if it uses one. The addon host's
[subtitle translation API](https://github.com/debridmediamanager/rex-addons/blob/main/docs/api.md#post-subtitlesidtranslate)
accepts cues and returns the translated text under the same cue IDs, so the caller can keep
the original timings. A subtitle of two rows is translated as one sentence and broken back into
two rows, so its meaning holds, blank rows kept. One with italics or other markup inside it (ASS's
`\h` and `\n` too), a dialogue whose rows are two speakers, or one translated into a language
written without spaces (Chinese, Japanese, Thai and the like) is translated row by row, its markup
kept. Languages are matched by their two- or three-letter codes; a source language the server has
no code for is left for it to detect.

## NASA Video Library

Open the **NASA Video Library** in Plex. The addon defaults to Artemis, Apollo and the International
Space Station collections. Edit **Topics and missions** to follow others. English captions that
NASA lists for a video are available through the addon host's
[subtitle search API](https://github.com/debridmediamanager/rex-addons/blob/main/docs/api.md#subtitles).

## Watchlist Sync

Enter each list as `Collection name | list URL`. Supply the credentials for the services you use.
Trakt uses an app client ID and an access token for lists that need sign-in. It accepts both public
`app.trakt.tv/lists/<id>` links and user list or watchlist links. MDBList uses an API key. Simkl
custom lists use an app client ID and a PRO or VIP access token. Each collection updates as its
list changes. Rex matches existing movies and shows, and collections created by the add-on follow
the list's order.
A list that can't be read keeps its titles from the last sync while the others update; the app
names it and the addon tries again within the hour (rex-addons 0.12; an older one names it in its
log). A list that was never read fails the sync instead, so no collection is emptied. Errors name
the list and say when Trakt refused the app client ID or MDBList the API key.

Watchlist Sync, Regional Discovery and Anime and Asian Drama require rex-addons 0.11 and a
Rex build with the feed collections route.

## Regional Discovery

Enter a TMDB read access token or API key and choose country codes such as `DE` and `PH`. The addon
creates **Popular**, **Recent** and **Free to watch** collections from titles in your Rex library
with matching TMDB IDs. Availability is sourced from TMDB and JustWatch.

## Anime and Asian Drama

**Anime airing this week** follows AniList's schedule for the next seven days and uses AniZip to
match shows already in Rex: every airing show in your libraries, whatever day it airs. AniZip is asked
about 30 new shows each sync and each show once, so a first sync may take a few to fill.
Add a TMDB read access token or API key for language-based drama collections such as **Korean drama**
or **South Indian drama**. Anime collections group whole shows.

## Trailers and Recaps

Sign in to the YouTube addon and enter a TMDB read access token or API key. Select titles by TMDB ID,
for example `movie 27205` or `show 1396 season 5`. Trailers and available season recaps appear in the
matching title's **Extras**. The language setting prefers localized videos and falls back to English.
A title without an official trailer gets its official teaser, then any trailer or teaser TMDB lists.
Once an extra is chosen it stays while TMDB lists it, in whatever order. Each trailer plays at the
YouTube addon's **Highest quality** once this addon has checked it; until then it plays YouTube's
360p file. It needs YouTube 1.3.0 or newer, and says so when the YouTube addon is older.

## Sports Highlights

Sign in to the YouTube addon and paste the official YouTube playlists for your teams or leagues.
You can add a collection name before a link, for example `Weekend highlights | playlist URL`.
For live fixtures, configure TheSportsDB in **IPTV** and map its broadcasters to existing channels.
Highlights play at the YouTube addon's **Highest quality** once this addon has checked them (ten new
ones each sync); until then they play YouTube's 360p file. It needs YouTube 1.3.0 or newer, and says
so when the YouTube addon is older.

## Subtitle Finder

Enter a SubDL key, a SubSource key, or both. Without either, the addon shows **Set a SubDL or
SubSource API key first**; an error from a search names the provider it came from, and says when that
provider refused its key. Search for a language in the Plex subtitle picker on a
Rex build with add-on subtitle search. If LibreTranslate is configured and the title already has an
external SRT track, the results can also include an option to translate that track into the requested
language.

## Writing addons

How addons work, and the `types/` folder these use (a copy of rex-addons' own):
[writing addons](https://github.com/debridmediamanager/rex-addons/blob/main/docs/writing-addons.md).

## License

MIT
