# Watchlist Sync

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Give each list a name and rex creates a collection in the matching library. A list with both
movies and shows can appear in both libraries. Only titles in rex appear. If you add a missing
title later, it joins automatically.

## Try an MDBList collection

1. In **Watchlist Sync → Settings**, enter your **MDBList API key**.
2. Paste either or both lines into **Lists to follow**. The text before `|` becomes the collection name.

   ```text
   IMDb Top 250 | https://mdblist.com/lists/aramil89/imdb-top-250
   IMDb Top 250 TV | https://mdblist.com/lists/treeman183/imdb-top-250-tv-shows
   ```

3. Set **Titles per collection** to **250** to include the full lists. The default is 100 and the maximum is 500.
4. Save, then open **Collections** in your Plex movie or TV library. Watchlist Sync checks for changes every six hours and keeps titles in list order.

<details>
<summary>Show Watchlist Sync settings on a computer (API key left blank)</summary>

![Watchlist Sync settings in rex-addons with two named MDBList lists](../../docs/images/watchlist-sync.png)

</details>

## Other list services

Use the same `Collection name | list URL` format. Only enter credentials for services you use.

- **Trakt** accepts `https://app.trakt.tv/lists/2142753`, user list links and watchlist links. Enter your Trakt app client ID and, for private lists, an access token.
- **Simkl** custom lists require an app client ID and a PRO or VIP access token.

## If a list fails to sync

If a list worked before, it keeps its last members while the others update. With rex-addons 0.12
or later the app names the failing list and retries within an hour. Older versions name it in
the log. If a new list fails on its first sync, all collections stay as they were. Check the
list URL and the credentials for that service.

Requires rex-addons 0.11 or later and a version of rex with the [collections API](https://github.com/debridmediamanager/rex/blob/main/docs/feed-api.md#collections-from-separate-sources).
