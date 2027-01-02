# Subtitle Finder

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Enter a SubDL key, a SubSource key, or both. Without either, the addon shows **Set a SubDL or
SubSource API key first**. An error from a search names the provider it came from, and says when that
provider refused its key. When only one of the two fails, you get the other's subtitles and the
rex-addons log names the one that failed. Search for a language in the Plex subtitle picker on a
rex build with addon subtitle search. If [AI Subtitle Translator](../ai-subtitles/README.md) or
[LibreTranslate](../libretranslate/README.md) is configured and the title already has an
external SRT track, the results can also include an option to translate that track into the requested
language.

<img src="../../docs/images/subtitle-finder.png" width="640" alt="Subtitle Finder settings with separate API key fields for SubDL and SubSource">
