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

In Plex, open a movie or episode with an external SRT. In **Search Subtitles**, choose a different
language and select **Translate from** for provider `ai-subtitles`. If you only have embedded
subtitles, download or upload an SRT first. The new track uses the original timings.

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
