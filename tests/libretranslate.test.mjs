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
