# Immich Home Videos

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Enter your Immich URL, an API key with `album.read`, `asset.read`, `asset.view` and `asset.download`,
and the names or IDs of the albums you want. With `asset.download`, videos play from their original
files; without it, from the copies Immich converts for its own players, often 720p. A video keeps
the file it was first imported with: a key given `asset.download` later plays originals for new
videos only, and a key that loses it can't play the videos imported with it, which the addon's
warnings and the error on play say. Each album becomes a show with its videos grouped by recording year.
The first import numbers videos in date order. Subsequent imports keep the existing episode numbers.
Album covers use the authenticated artwork relay when the host provides it. A new address for the
same server keeps your videos and their history.

<img src="../../docs/images/immich.png" width="640" alt="Immich settings with the Family Trips and School Concerts albums selected">
