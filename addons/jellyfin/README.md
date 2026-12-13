# Jellyfin

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Enter the server URL and an API key. Choose library names or IDs, or leave the list empty to import
movies and episodes from the server's libraries. In Plex, open **Jellyfin Movies** or **Jellyfin
Shows**. Rex reads the media bytes from Jellyfin when you play. Plex manages viewing progress for
the imported titles. Films in collections are imported too. A title Jellyfin has in several
versions arrives as one title with each version, when it has TMDB or IMDb ids (otherwise only its
first, and the addon's warnings say so); a file holding
several episodes is placed on its first. A film split into several files plays its first file only.
A new address for the same server keeps your titles and their history.

<img src="../../docs/images/jellyfin.png" width="640" alt="Jellyfin settings with Movies and TV Shows selected from a local server">
