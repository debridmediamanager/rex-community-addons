import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// /languages as LibreTranslate 1.10.0 answered it on 2026-12-06: a server of our own with the
// English, Spanish, Portuguese and both Chinese models, and libretranslate.com with every model.
const { default: libretranslate } = await import(process.env.REX_TEST_LIBRETRANSLATE_SOURCE || "../addons/libretranslate/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/libretranslate/${name}`, import.meta.url), "utf8"));

const config = { server: "192.168.88.244:18605" };

// Which code the addon asks the server to translate into, for the language rex names.
async function target(t, languages, to) {
  const list = await fixture(languages);
  let asked;
  t.mock.method(globalThis, "fetch", async (link, options) => {
    if (link.endsWith("/languages")) return { ok: true, status: 200, json: async () => list };
    const body = JSON.parse(options.body);
    asked = body.target;
    return { ok: true, status: 200, json: async () => ({ translatedText: body.q.map((text) => `[${body.target}] ${text}`) }) };
  });
  await libretranslate.translate({ from: "en", to, lines: [{ id: "1", text: "Hello, my friend." }] }, { config });
  t.mock.restoreAll();
  return asked;
}

test("LibreTranslate translates into Chinese on a server that calls it zh-Hans and zh-Hant", async (t) => {
  for (const to of ["zh-Hans", "zh", "zh-CN", "chi", "zho"]) assert.equal(await target(t, "languages-1.10.0-en-es-pt-zh.json", to), "zh-Hans", to);
  for (const to of ["zh-Hant", "zh-TW", "zt"]) assert.equal(await target(t, "languages-1.10.0-en-es-pt-zh.json", to), "zh-Hant", to);
});

test("LibreTranslate translates into Brazilian Portuguese when the server has it", async (t) => {
  for (const to of ["pt-BR", "pob"]) assert.equal(await target(t, "libretranslate.com-languages.json", to), "pt-BR", to);
  assert.equal(await target(t, "libretranslate.com-languages.json", "pt"), "pt");
  assert.equal(await target(t, "languages-1.10.0-en-es-pt-zh.json", "pt-BR"), "pt");
});

test("LibreTranslate translates into Norwegian for no, nor and nb", async (t) => {
  for (const to of ["no", "nor", "nb"]) assert.equal(await target(t, "libretranslate.com-languages.json", to), "nb", to);
});

// A subtitle of two rows is one sentence: translated row by row, "I don't think that / the car is
// red." became "No lo creo / el coche está rojo." ("I don't believe it / the car is red"). The
// server's answers are LibreTranslate 1.10.0's (translate-1.10.0-en-es.json).
test("LibreTranslate translates a subtitle's rows as one sentence and keeps its rows", async (t) => {
  const { translations } = await fixture("translate-1.10.0-en-es.json");
  const languages = await fixture("languages-1.10.0-en-es-pt-zh.json");
  const asked = [];
  t.mock.method(globalThis, "fetch", async (link, options) => {
    if (link.endsWith("/languages")) return { ok: true, status: 200, json: async () => languages };
    const body = JSON.parse(options.body);
    asked.push(...body.q);
    return { ok: true, status: 200, json: async () => ({ translatedText: body.q.map((text) => translations[text]) }) };
  });
  const { lines } = await libretranslate.translate({ from: "en", to: "es", lines: [
    { id: "1", text: "I don't think that\nthe car is red." },
    { id: "2", text: "<i>Walter, I am getting\nmarried tomorrow.</i>" },
    { id: "3", text: "- Hi.\n- Hello." },
  ] }, { config });
  assert.deepEqual(lines, [
    { id: "1", text: "No creo que el\ncoche sea rojo." },
    { id: "2", text: "<i>Walter, me voy\na casar mañana.</i>" },
    // Two speakers stay two translations.
    { id: "3", text: "- Hola.\n- Hola." },
  ]);
  assert.deepEqual(asked, ["I don't think that the car is red.", "Walter, I am getting married tomorrow.", "- Hi.", "- Hello."]);
});

// Answers LibreTranslate 1.10.0 gave on 2026-12-06 (translate-1.10.0-rows-rv3.json), keyed by what
// was asked, for the requests of this version and of the one before.
async function recorded(t) {
  const { translations } = await fixture("translate-1.10.0-rows-rv3.json");
  const languages = await fixture("languages-1.10.0-en-es-pt-zh.json");
  languages.push({ code: "ja", name: "Japanese", targets: ["en", "es", "ja"] });
  const asked = [];
  t.mock.method(globalThis, "fetch", async (link, options) => {
    if (link.endsWith("/languages")) return { ok: true, status: 200, json: async () => languages };
    const body = JSON.parse(options.body);
    asked.push(...body.q);
    return { ok: true, status: 200, json: async () => ({ translatedText: body.q.map((text) => translations[body.target][text]) }) };
  });
  return asked;
}

const translate = async (to, texts) => (await libretranslate.translate(
  { from: "en", to, lines: texts.map((text, index) => ({ id: String(index), text })) }, { config })).lines.map((line) => line.text);

// ASS's \h (hard space) and \n (soft break) went to the server inside one sentence, which dropped
// the words around them: "Wait\hhere\nplease, my friend." came back "Espera, amigo mío."
test("LibreTranslate keeps ASS's \\h and \\n as markup and \\N as a row break", async (t) => {
  const asked = await recorded(t);
  assert.deepEqual(await translate("es", ["Wait\\hhere\\nplease, my friend.", "{\\an8}Where are you going\\Nso late at night?"]),
    ["Espera\\haquí\\npor favor, amigo mío.", "{\\an8}¿Adónde vas tan\\Ntarde por la noche?"]);
  assert.deepEqual(asked, ["Wait", "here", "please, my friend.", "Where are you going so late at night?"]);
});

// Japanese has no spaces to break a sentence back into rows at: a subtitle of two rows came back as
// one ("車が赤くなっているとは思いません."). Into such a language it is translated row by row.
test("LibreTranslate keeps a subtitle's rows in a language written without spaces", async (t) => {
  const asked = await recorded(t);
  assert.deepEqual(await translate("ja", ["I don't think that\nthe car is red."]), ["考えない\n車は赤です."]);
  assert.deepEqual(asked, ["I don't think that", "the car is red."]);
});

test("LibreTranslate keeps a blank row inside a subtitle", async (t) => {
  await recorded(t);
  assert.deepEqual(await translate("es", ["First line.\n\nSecond line."]), ["Primera línea.\n\nSegunda línea."]);
});

test("LibreTranslate says why the server refused a translation", async (t) => {
  const refused = await fixture("invalid-api-key-1.10.0.json");
  const languages = await fixture("languages-1.10.0-en-es-pt-zh.json");
  t.mock.method(globalThis, "fetch", async (link) => link.endsWith("/languages")
    ? { ok: true, status: 200, json: async () => languages }
    : { ok: false, status: refused.status, json: async () => refused.body });
  await assert.rejects(translate("es", ["Hello."]), { message: "LibreTranslate translation answered 403: Invalid API key" });
});

// Plex and Matroska tag a stream with ISO 639-2 codes, B (cze) or T (ces); a region of
// Traditional Chinese (zh-Hant-TW) was translated into Simplified.
test("LibreTranslate finds every language the server has by its three-letter codes and regions", async (t) => {
  const expected = {
    "zh-Hant-TW": "zh-Hant", "zh-Hans-CN": "zh-Hans", "zh-MO": "zh-Hant", cze: "cs", ces: "cs", slo: "sk", slk: "sk",
    slv: "sl", gre: "el", alb: "sq", sqi: "sq", baq: "eu", eus: "eu", bul: "bg", cat: "ca", est: "et", lit: "lt", lav: "lv",
    gle: "ga", glg: "gl", aze: "az", ben: "bn", epo: "eo", fil: "tl", srp: "sr", swa: "sw", urd: "ur", kir: "ky", iw: "he",
  };
  for (const [to, code] of Object.entries(expected)) assert.equal(await target(t, "libretranslate.com-languages.json", to), code, to);
});

test("LibreTranslate lets the server find out a source language it has no code for", async (t) => {
  const languages = await fixture("libretranslate.com-languages.json");
  let source;
  t.mock.method(globalThis, "fetch", async (link, options) => {
    if (link.endsWith("/languages")) return { ok: true, status: 200, json: async () => languages };
    const body = JSON.parse(options.body);
    source = body.source;
    return { ok: true, status: 200, json: async () => ({ translatedText: body.q.map((text) => `[es] ${text}`) }) };
  });
  await libretranslate.translate({ from: "und", to: "es", lines: [{ id: "1", text: "Hello." }] }, { config });
  assert.equal(source, "auto");
});
