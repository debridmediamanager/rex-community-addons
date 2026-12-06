const LANGUAGE_ALIASES = new Map(Object.entries({
  ara: "ar", chi: "zh", dan: "da", deu: "de", dut: "nl", ell: "el", eng: "en", fas: "fa", fin: "fi",
  fra: "fr", fre: "fr", ger: "de", heb: "he", hin: "hi", hun: "hu", ind: "id", ita: "it",
  jpn: "ja", kor: "ko", may: "ms", msa: "ms", nld: "nl", nor: "nb", per: "fa", pol: "pl",
  por: "pt", pob: "pt", ron: "ro", rum: "ro", rus: "ru", spa: "es", swe: "sv", tgl: "tl",
  tha: "th", tur: "tr", ukr: "uk", vie: "vi", zho: "zh", "zh-hans": "zh", "zh-hant": "zt",
}));

function language(code, supported) {
  const tag = code.toLowerCase().replace(/_/g, "-");
  const primary = tag.split("-")[0];
  const match = [tag, LANGUAGE_ALIASES.get(tag), LANGUAGE_ALIASES.get(primary), primary].find((candidate) => supported.has(candidate));
  if (!match) throw new Error(`LibreTranslate does not have the ${code} language installed`);
  return match;
}

export default {
  async translate(batch, { config }) {
    const address = config.server.trim();
    const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "");
    const response = await fetch(`${base}/languages`);
    if (!response.ok) throw new Error(`LibreTranslate languages answered ${response.status}`);
    const languages = await response.json();
    if (!Array.isArray(languages)) throw new Error("LibreTranslate returned an invalid list of languages");
    const supported = new Set(languages.map((entry) => entry.code));
    const source = batch.from ? language(batch.from, supported) : "auto";
    const target = language(batch.to, supported);

    const segments = [];
    const lines = batch.lines.map(({ id, text }) => ({
      id,
      parts: text.split(/(<\/?[a-z][^>\r\n]*>|\{\\[^}\r\n]*\}|\\[Nnh]|\r\n|\n|\r)/i).map((part, index) => {
        if (index % 2 || !/\p{L}/u.test(part)) return part;
        const [, before, words, after] = part.match(/^(\s*)(.*?)(\s*)$/s);
        const slot = segments.push(words) - 1;
        return { before, after, slot };
      }),
    }));
    const translated = [];
    for (let offset = 0; offset < segments.length; offset += 25) {
      const q = segments.slice(offset, offset + 25);
      const result = await fetch(`${base}/translate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q, source, target, format: "text", ...(config.api_key ? { api_key: config.api_key } : {}) }),
      });
      if (!result.ok) throw new Error(`LibreTranslate translation answered ${result.status}`);
      const { translatedText } = await result.json();
      if (!Array.isArray(translatedText) || translatedText.length !== q.length || translatedText.some((text) => typeof text !== "string" || !text.trim())) {
        throw new Error("LibreTranslate returned an incomplete translation");
      }
      translated.push(...translatedText);
    }
    return {
      lines: lines.map(({ id, parts }) => ({
        id, text: parts.map((part) => typeof part === "string" ? part : `${part.before}${translated[part.slot].trim()}${part.after}`).join(""),
      })),
    };
  },
};
