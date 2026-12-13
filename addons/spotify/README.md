# Spotify

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Your Spotify library becomes music in Plexamp and every Plex app, in a music library called
Spotify: Liked Songs, your playlists (and those you follow) and your saved albums, each song
with Spotify's title, album, artist, track number, release date and cover, under its album and its
album's artist. Each Spotify playlist, and Liked Songs, is a playlist in Plex in Spotify's order. A
song in several playlists is there once.

<img src="../../docs/images/spotify-plexamp.webp" width="360" alt="The Spotify library in Plexamp with recent plays and newly added albums">

- **The sound comes from YouTube.** Spotify doesn't let apps like this one play its music, so each
  song plays as its recording on YouTube, through the [YouTube addon](../youtube/README.md): YouTube Music's own recording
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

<img src="../../docs/images/spotify.png" width="640" alt="Spotify settings with Liked Songs, playlists and saved albums enabled and 30 songs checked per sync">
