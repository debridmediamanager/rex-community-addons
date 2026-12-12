# Podcasts

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Paste the publisher's public audio RSS feed in **Podcast RSS feed links**, for example
`https://feed.syntax.fm/rss`. Each podcast becomes an album, ordered newest episode first, in
the **Podcasts** music library. Plex and Plexamp stream the episode audio from the links in the
feed. **Latest episodes per podcast** defaults to 25 and can be set as high as 200.

<details>
<summary>Show Podcasts settings on a computer (five latest episodes)</summary>

![Podcasts settings in rex-addons with the Syntax RSS feed and episode limit](../../docs/images/podcasts.png)

</details>

The addon reads RSS feeds with MP3, M4A, AAC, Ogg, WAV or FLAC audio enclosures. A feed over
8 MB is read from its start and its end, where its newest episodes are, if its server answers
`Range` requests, as podcast hosts do. A feed that fails to load keeps the episodes it had,
and the app says which feed failed; the others still update.
