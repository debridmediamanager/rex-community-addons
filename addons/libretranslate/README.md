# LibreTranslate Subtitles

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Enter a LibreTranslate server URL and its API key if it uses one. The addon host's
[subtitle translation API](https://github.com/debridmediamanager/rex-addons/blob/main/docs/api.md#post-subtitlesidtranslate)
accepts cues and returns the translated text under the same cue IDs, so the caller can keep
the original timings. A subtitle of two rows is translated as one sentence and broken back into
two rows, so its meaning holds, blank rows kept. One with italics or other markup inside it (ASS's
`\h` and `\n` too), a dialogue whose rows are two speakers, or one translated into a language
written without spaces (Chinese, Japanese, Thai and the like) is translated row by row, its markup
kept. Languages are matched by their two- or three-letter codes; a source language the server has
no code for is left for it to detect.

<img src="../../docs/images/libretranslate.png" width="640" alt="LibreTranslate settings with a local server on port 5000 and the optional API key left blank">
