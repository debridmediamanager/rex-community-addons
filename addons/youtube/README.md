# YouTube

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Your **YouTube** library in Plex groups videos by channel. Each channel appears
as a show and each video as an episode with its YouTube title, date and picture.
Plex keeps each playlist in YouTube order. A video on several playlists appears
in the library only once.

## Sign in and choose playlists

1. Select **Sign in to YouTube**. On your phone, open [google.com/device](https://google.com/device)
   and enter the code shown in the app. This uses YouTube's TV sign-in.
   Signing out in the app revokes access.
2. In **Settings**, choose whether to include **Liked videos**, **Watch later**
   and **Your own playlists**. All three are on by default.
3. Paste any other public or unlisted playlist links into **More playlists**.
4. Set **Videos per playlist** and save. The default is the first 200 videos
   in playlist order. For Liked videos, those are the newest ones.

## Playback quality

Set **Highest quality** to 1080 (the default), 720, 480 or 360. At higher
resolutions, rex uses [FFmpeg](https://github.com/debridmediamanager/rex/blob/main/docs/setup.md#transcoding)
to join YouTube's separate H.264 video and AAC audio during playback without
converting them. At 360p, or when that pair is unavailable, rex plays the
360p MP4 directly. Changing the quality checks every video again in batches.

## When videos appear

The addon reads playlists every six hours and checks up to 30 videos each hour.
Large playlists can take several hours to fill. Private, deleted, members-only and
live videos are skipped. YouTube's TV app supplies no video descriptions.

Before listing a video, the addon requests its file links and reads up to a few
hundred KB to check playback. It streams the video when you press play and requests
fresh links each time because they expire after six hours. When YouTube changes
its player script, the addon fetches it (about 2.5 MB) and keeps the part needed
to open video links.

## Check the current player

From the repository root, run `python3 tests/check-youtube-player.py` with `rex-addons`
on your PATH. It runs the addon's player code inside a temporary rex-addons sandbox and
checks both link transformations. It needs no sign-in or running server and exits nonzero
on failure. A pass covers the player script only. Account access and actual media playback
still need a signed-in test.
