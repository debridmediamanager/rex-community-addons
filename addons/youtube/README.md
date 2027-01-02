# YouTube

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository) · [Troubleshoot playback](#check-the-current-player)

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

To follow [Blender’s open movies](https://www.youtube.com/playlist?list=PL6B3937A5D230E335), add the playlist as shown below.

<img src="../../docs/images/youtube.png" width="640" alt="YouTube settings with the Blender playlist added, 200 videos per playlist and 1080p selected">

## Playback quality

Set **Highest quality** to 1080 (the default), 720, 480 or 360. At higher
resolutions, rex uses [FFmpeg](https://github.com/debridmediamanager/rex/blob/main/docs/setup.md#transcoding)
to join YouTube's separate H.264 video and AAC audio during playback without
converting them. At 360p, or when that pair is unavailable, rex plays the
360p MP4 directly. If YouTube offers a better picture but it fails the check, the addon
tries again once a day, up to five times. Changing the quality checks every video again in batches.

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

If playlists still sync but YouTube videos or [Spotify tracks](../spotify/README.md)
stop playing, check whether the addon can still build stream links with YouTube's
current TV player.

On a computer with `rex-addons` on your PATH, run this from the repository root.

```sh
python3 tests/check-youtube-player.py
```

The check uses a temporary sandbox. You don't need to sign in or start a server.

- **Both samples pass.** The addon can process the current player script. Play the
  affected video or track while signed in to check account access and streaming.
- **The check times out.** Retry when the computer is less busy. The sandbox limits
  how long the player code can run.
- **The player check keeps failing.** Check for a YouTube addon update under
  **Repositories**. After updating, retry playback. If it still fails, include the
  player ID and error message when reporting the problem.
