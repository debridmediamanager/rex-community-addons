# Internet Radio

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Use the country code, language or station name settings to find stations in Radio Browser. For
example, enter `Power POP` as a station name. You can tune to the imported stations in Plex Live TV.
It takes audio-only HLS streams at their highest bitrate, lists a station once when Radio Browser
has it under two links to the same stream, and each station keeps its channel number across syncs,
also when a search misses it for a while.
A station whose link isn't an audio-only HLS stream is left out, and when none plays the app says
why for the first few. Playback uses FFmpeg on the rex server.

<img src="../../docs/images/radio.png" width="640" alt="Internet Radio searching for Power POP by station name with no country or language filter">
