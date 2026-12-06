// Codes a server may have for a language that rex names otherwise, best first, all lower case:
// ISO 639-2 (both its B and T codes, as Matroska and Plex tag streams), retired two-letter codes,
// and the Chinese, Portuguese and Norwegian variants. LibreTranslate 1.6 and later call Chinese
// zh-Hans and zh-Hant and Brazilian Portuguese pt-BR, older servers zh, zt and pb.
const LANGUAGE_ALIASES = new Map(Object.entries({
  alb: ["sq"], ara: ["ar"], aze: ["az"], baq: ["eu"], ben: ["bn"], bul: ["bg"], cat: ["ca"], ces: ["cs"],
  cze: ["cs"], dan: ["da"], deu: ["de"], dut: ["nl"], ell: ["el"], eng: ["en"], epo: ["eo"], est: ["et"],
  eus: ["eu"], fas: ["fa"], fil: ["tl"], fin: ["fi"], fra: ["fr"], fre: ["fr"], ger: ["de"], gle: ["ga"],
  glg: ["gl"], gre: ["el"], heb: ["he"], hin: ["hi"], hun: ["hu"], in: ["id"], ind: ["id"], ita: ["it"],
  iw: ["he"], jpn: ["ja"], kir: ["ky"], kor: ["ko"], lav: ["lv"], lit: ["lt"], may: ["ms"], msa: ["ms"],
  nld: ["nl"], per: ["fa"], pol: ["pl"], por: ["pt"], ron: ["ro"], rum: ["ro"], rus: ["ru"], slk: ["sk"],
  slo: ["sk"], slv: ["sl"], spa: ["es"], sqi: ["sq"], srp: ["sr"], swa: ["sw"], swe: ["sv"], tgl: ["tl"],
  tha: ["th"], tur: ["tr"], ukr: ["uk"], urd: ["ur"], vie: ["vi"],
  zh: ["zh-hans", "zh"], "zh-cn": ["zh-hans", "zh"], "zh-sg": ["zh-hans", "zh"], zho: ["zh-hans", "zh"], chi: ["zh-hans", "zh"],
  "zh-hans": ["zh-hans", "zh"], "zh-hant": ["zh-hant", "zt"], "zh-tw": ["zh-hant", "zt"], "zh-hk": ["zh-hant", "zt"],
  "zh-mo": ["zh-hant", "zt"], zt: ["zh-hant", "zt"],
  "pt-br": ["pt-br", "pb", "pt"], pob: ["pt-br", "pb", "pt"], pb: ["pt-br", "pb", "pt"],
  no: ["nb", "no"], nor: ["nb", "no"], nob: ["nb", "no"],
}));

// Languages written without spaces between words: a translation into them can't be broken back
// into rows at spaces, so their subtitles are translated row by row.
const SPACELESS = new Set(["zh", "zt", "ja", "th", "lo", "km", "my", "bo", "dz"]);

// The server's own code for a language rex names, matched without regard to case; undefined when
// it has none. A tag with a script (zh-Hant-TW) is tried by its script before its language alone.
function language(code, supported) {
  const tag = code.toLowerCase().replace(/_/g, "-");
  const [primary, second] = tag.split("-");
  const script = /^[a-z]{4}$/.test(second ?? "") ? `${primary}-${second}` : undefined;
  const candidates = [tag, ...(LANGUAGE_ALIASES.get(tag) ?? []),
    ...(script ? [script, ...(LANGUAGE_ALIASES.get(script) ?? [])] : []), ...(LANGUAGE_ALIASES.get(primary) ?? []), primary];
  const match = candidates.find((candidate) => supported.has(candidate));
  return match === undefined ? undefined : supported.get(match);
}

// What a request that failed answered, with the server's own reason ("Invalid API key").
async function failure(response, what) {
  let reason = "";
  try {
    const body = await response.json();
    if (typeof body?.error === "string" && body.error.trim()) reason = `: ${body.error.trim().slice(0, 200)}`;
  } catch {
    // No JSON: the status says it.
  }
  return new Error(`LibreTranslate ${what} answered ${response.status}${reason}`);
}

const ROW_BREAK = /\r\n|\n|\r|\\N/;
const MARKUP = /<\/?[a-z][^>\r\n]*>|\{\\[^}\r\n]*\}/i;
// ASS's soft break and hard space: markup, kept where they are. `\N` is a row break.
const ASS_CODE = /\\[nh]/;

/**
 * A subtitle translated as one sentence: its rows joined, so "I don't think that / the car is
 * red." is not translated as two sentences ("No lo creo / el coche está rojo"). Only a cue whose
 * markup wraps all of it (`<i>...</i>`, `{\an8}...`): LibreTranslate translates the text between
 * tags piece by piece even in its HTML mode, so a cue with markup inside keeps the row-by-row
 * translation, as does a dialogue cue whose rows are two speakers ("- Hi.\n- Hello."). A blank row
 * stays where it was.
 */
function wholeCue(text) {
  const [, open, body, close] = text.match(/^((?:\s*(?:<[a-z][^>\r\n]*>|\{\\[^}\r\n]*\}))*)([\s\S]*?)((?:<\/[a-z][^>\r\n]*>\s*)*)$/i);
  if (MARKUP.test(body) || ASS_CODE.test(body) || !/\p{L}/u.test(body)) return undefined;
  const separator = body.match(ROW_BREAK)?.[0] ?? "\n";
  const all = body.split(ROW_BREAK).map((row) => row.trim());
  const parts = all.filter(Boolean);
  if (parts.length > 1 && parts.filter((row) => /^[-\u2013\u2014]/.test(row)).length > 1) return undefined;
  const blanks = all.flatMap((row, index) => (row ? [] : [index]));
  return { open, close, separator, blanks, rows: Math.max(1, parts.length), sentence: parts.join(" ") };
}

/** The pieces of a cue between its markup and row breaks, each a sentence to translate. */
function pieces(text, segments) {
  return text.split(/(<\/?[a-z][^>\r\n]*>|\{\\[^}\r\n]*\}|\\[Nnh]|\r\n|\n|\r)/i).map((part, index) => {
    if (index % 2 || !/\p{L}/u.test(part)) return part;
    const [, before, words, after] = part.match(/^(\s*)(.*?)(\s*)$/s);
    const slot = segments.push(words) - 1;
    return { before, after, slot };
  });
}

/** A translated sentence broken at spaces into `count` rows of about even length, as the source was. */
function rows(text, count) {
  const words = text.split(/\s+/).filter(Boolean);
  if (count < 2 || words.length < 2) return [text];
  const target = text.length / Math.min(count, words.length);
  const out = [];
  let row = "";
  for (const [index, word] of words.entries()) {
    const left = words.length - index;
    const rowsLeft = count - out.length;
    if (row && rowsLeft > 1 && (row.length + 1 + word.length / 2 > target || left < rowsLeft)) {
      out.push(row);
      row = word;
    } else {
      row = row ? `${row} ${word}` : word;
    }
  }
  out.push(row);
  return out;
}

/** The rows with the source's blank rows put back at their places. */
function withBlanks(list, blanks) {
  const out = [...list];
  for (const index of blanks) out.splice(index, 0, "");
  return out;
}

export default {
  async translate(batch, { config }) {
    const address = config.server.trim();
    const base = (address.includes("://") ? address : `http://${address}`).replace(/\/+$/, "");
    const response = await fetch(`${base}/languages`);
    if (!response.ok) throw await failure(response, "languages");
    const languages = await response.json();
    if (!Array.isArray(languages)) throw new Error("LibreTranslate returned an invalid list of languages");
    const supported = new Map(languages.filter((entry) => typeof entry?.code === "string").map((entry) => [entry.code.toLowerCase(), entry.code]));
    // A source the server doesn't know by that code is left for it to find out.
    const source = (batch.from && language(batch.from, supported)) || "auto";
    const target = language(batch.to, supported);
    if (!target) throw new Error(`LibreTranslate does not have the ${batch.to} language installed`);
    const spaceless = SPACELESS.has(target.toLowerCase().split("-")[0]);

    const segments = [];
    const lines = batch.lines.map(({ id, text }) => {
      const whole = spaceless ? undefined : wholeCue(text);
      if (whole) return { id, whole: { ...whole, slot: segments.push(whole.sentence) - 1 } };
      return { id, parts: pieces(text, segments) };
    });
    const translated = [];
    for (let offset = 0; offset < segments.length; offset += 25) {
      const q = segments.slice(offset, offset + 25);
      const result = await fetch(`${base}/translate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q, source, target, format: "text", ...(config.api_key ? { api_key: config.api_key } : {}) }),
      });
      if (!result.ok) throw await failure(result, "translation");
      const { translatedText } = await result.json();
      if (!Array.isArray(translatedText) || translatedText.length !== q.length || translatedText.some((text) => typeof text !== "string" || !text.trim())) {
        throw new Error("LibreTranslate returned an incomplete translation");
      }
      translated.push(...translatedText);
    }
    return {
      lines: lines.map(({ id, whole, parts }) => ({
        id,
        text: whole
          ? `${whole.open}${withBlanks(rows(translated[whole.slot].trim(), whole.rows), whole.blanks).join(whole.separator)}${whole.close}`
          : parts.map((part) => typeof part === "string" ? part : `${part.before}${translated[part.slot].trim()}${part.after}`).join(""),
      })),
    };
  },
};
