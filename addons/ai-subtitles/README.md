# AI Subtitle Translator

[All addons](../../README.md#addons-in-this-repository) · [Installation](../../README.md#add-this-repository)

Install **AI Subtitle Translator** from this repository. Choose a provider and enter the model ID
available on your account or server. Use rex-addons 0.10 or later and a rex build that offers
subtitle translation in Plex.

| Provider | Settings |
|---|---|
| OpenAI | Enter your OpenAI API key and a Chat Completions model with structured outputs. |
| Google Gemini | Enter your Gemini API key and a model that supports structured output. |
| Anthropic Claude | Enter your Anthropic API key and a Messages model. |
| Ollama | Enter the server's LAN address, such as `http://192.168.1.20:11434`, and the installed model name including its tag. Use a model that supports structured output. |
| OpenAI-compatible server | Enter the API base, such as `https://example.org/v1`, and the server's own key if required. The model must follow instructions to return JSON. |

Use a server you trust. The addon host blocks `localhost` and `127.0.0.1`. A bare server address
uses HTTP, so use HTTPS for remote servers. Only the selected provider receives the subtitle text
and surrounding dialogue. Cloud providers may charge for each request, including retries.

## Translate subtitles in Plex Web

1. Open a movie or episode with an external SRT that shows a language, such as **English (SRT External)**.
   Open the **Subtitles** menu and choose **Search...**. If you only see embedded tracks or an
   upload without a language, add a language-tagged SRT through your media source first.

   <img src="../../docs/images/ai-subtitles-source.webp" width="405" alt="Plex Web subtitle menu with English (SRT External) checked and Search below it">

2. Choose the language you want. For German, select **Deutsch**, then choose **Translate from English**
   with `ai-subtitles` under it. The language after **from** is the original track's language.

   ![Plex Web search for Deutsch showing Translate from English and the ai-subtitles provider](../../docs/images/ai-subtitles-translate.webp)

3. When the translation finishes, check **Subtitles** on the movie or episode page.
   **Deutsch (SRT ai-subtitles)** is now selected. The translated track keeps the original timings.

   ![Sintel in Plex Web with English audio and Deutsch (SRT ai-subtitles) selected](../../docs/images/ai-subtitles-german.webp)

These screenshots show [Sintel](https://durian.blender.org/) by the Blender Foundation in Plex Web.
The example used a local test endpoint for the German translation.

## Languages and timing

The addon accepts every language code rex-addons sends it. Plex determines which languages you can
pick. rex usually sends the base language, with a special case for Brazilian Portuguese. To choose
a writing system or region, add a tag to **Preferred language variants** for each language you
want to customize. For example, `zh-Hant` requests Traditional Chinese when rex sends `zh`.
An explicit region or script in the request always takes precedence. The
[translation API](https://github.com/debridmediamanager/rex-addons/blob/main/docs/api.md#post-subtitlesidtranslate)
can also pass tags such as `zh-Hant`, `sr-Latn` or `es-419` directly. Quality and language
coverage depend on your model.

The host sends up to 100 cues at a time with up to 10 on either side for context. It retries
invalid batches in smaller groups and caches completed translations for 30 days. A failed line
can remain in the original language. Each batch has 90 seconds to finish. If a local model times
out on the first request, load it before choosing the translation in Plex. For repeated timeouts,
try a faster model.
