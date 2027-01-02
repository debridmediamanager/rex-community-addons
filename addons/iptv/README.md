# IPTV

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

## Add channels and a guide

Enter an extended M3U playlist URL and, optionally, an XMLTV URL. The playlist can use relative
stream links. When the XMLTV guide and the M3U use the same channel IDs, the programmes appear in
Plex Live TV. Enter a group to import only those channels. A private playlist, guide or stream
host needs its address and port in **Local server address**. Use an XML guide that the URL serves
as XML, including with HTTP compression. A downloadable `.gz` archive isn't read: the channels then
sync without a guide and the app says why. A guide that fails to load keeps each channel's
programmes from the last sync that read it, for the next two days, and is tried again an hour later.

<img src="../../docs/images/iptv.png" width="640" alt="IPTV settings for an M3U playlist and an optional XMLTV guide">

## Playback and channel numbers

Live playback uses FFmpeg on the rex server, at the best quality each stream offers. Only HLS
streams play: an entry that is a radio stream or MPEG-TS is left out with a note, without being
downloaded, and when no channel plays the app says why for the first few. A stream that
stops answering leaves the lineup at the next sync, and is deleted in rex rather than kept in its
trash (rex-addons from 2026-12-06 on). Channels use their M3U numbers when supplied,
with unnumbered channels starting at 500 by default.

## Owncast

Choose **Owncast Directory** under **Channel source** to browse the directory's public live streams.
You can filter by an Owncast tag such as `music` or `streaming`. The directory provides a live
lineup, so stations appear as they go online and leave when the lineup changes.

## Multiple playlists and Stremio Live TV

Use **Additional M3U playlists** and **Additional XMLTV guides** to combine lineups. Streams that
share a `tvg-id` become backups for the same channel. **Stremio Live TV manifest URLs** accepts a
configured Stremio TV add-on link, with a choice of TV catalog IDs and native EPG support. TheSportsDB
channel matches add sports fixtures when the existing guide leaves that time open.
Use **Channel group or tag** to filter on a Stremio catalog name or genre before applying the
channel limit. **Stremio channel name contains** filters by name before rex checks the streams.
When one playlist or Stremio manifest can't be read, its channels from the last sync stay in Live
TV, a warning names it by its setting and server, and the addon tries again in an hour. A channel
whose backup stream played is not reported. One left out because its Stremio streams need request
headers, or because it has none, is. A catalog's channel logo given as a relative path is
left out, so it never resolves against a manifest link that carries a token.

<img src="../../docs/images/iptv-sports.png" width="640" alt="IPTV sports guide mapping TSN 1 to channel 500 and following the English Premier League">

## PenguPlay

For PenguPlay, enable Live TV in its setup and add the configured manifest link. Enter
`pp-live-channels` under **Stremio TV catalog IDs** to import the channel guide. If a stream
redirects to a numeric IP address, enter that server's address and port in **Local server address**.

<img src="../../docs/images/iptv-search.png" width="640" alt="PenguPlay catalog pp-live-channels filtered to channel names containing NHK World Japan">
