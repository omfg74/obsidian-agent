import assert from "node:assert/strict";
import test from "node:test";
import { SEARCH_LINE_LIMIT, SEARCH_MATCH_LIMIT, SEARCH_OUTPUT_LIMIT, SEARCH_QUERY_LIMIT, formatSearchHits, searchArgs, searchInText, searchablePath } from "./search.ts";

test("searchArgs проверяет запрос и нормализует путь", () => {
  assert.deepEqual(searchArgs({ query: "привет" }), { query: "привет", path: "" });
  assert.deepEqual(searchArgs({ query: "  привет  ", path: undefined }), { query: "привет", path: "" });
  assert.deepEqual(searchArgs({ query: "x", path: " /папка/ " }), { query: "x", path: "папка" });
  assert.deepEqual(searchArgs({ query: "x", path: "папка/подпапка/" }), { query: "x", path: "папка/подпапка" });
  assert.throws(() => searchArgs({}), /search_vault: query должен быть строкой/);
  assert.throws(() => searchArgs({ query: 42 }), /search_vault: query должен быть строкой/);
  assert.throws(() => searchArgs({ query: "   " }), /search_vault: пустой запрос/);
  assert.throws(() => searchArgs({ query: "первая\nвторая" }), /поиск идёт построчно, запрос должен быть одной строкой/);
  assert.throws(() => searchArgs({ query: "первая\rвторая" }), /одной строкой/);
  assert.equal(searchArgs({ query: "первая\n" }).query, "первая");
  assert.throws(() => searchArgs({ query: "а".repeat(SEARCH_QUERY_LIMIT + 1) }), /search_vault: запрос длиннее 200 символов/);
  assert.equal(searchArgs({ query: "а".repeat(SEARCH_QUERY_LIMIT) }).query.length, SEARCH_QUERY_LIMIT);
  assert.throws(() => searchArgs({ query: "x", path: 42 }), /search_vault: path должен быть строкой/);
  assert.deepEqual(searchArgs({ query: "x", path: "папка//подпапка" }), { query: "x", path: "папка/подпапка" });
  assert.deepEqual(searchArgs({ query: "x", path: " /папка// " }), { query: "x", path: "папка" });
  assert.throws(() => searchArgs({ query: "x", path: ".obsidian" }), /папку \.obsidian не читаю/);
  assert.throws(() => searchArgs({ query: "x", path: ".obsidian/plugins" }), /папку \.obsidian не читаю/);
  assert.throws(() => searchArgs({ query: "x", path: "a/.git" }), /такой путь читать нельзя/);
  assert.throws(() => searchArgs({ query: "x", path: ".hidden" }), /такой путь читать нельзя/);
});

test("searchablePath пропускает только текстовые заметки", () => {
  assert.ok(searchablePath("заметка.md"));
  assert.ok(searchablePath("заметка.MD"));
  assert.ok(searchablePath("папка/заметка.markdown"));
  assert.ok(searchablePath("папка/текст.txt"));
  assert.ok(!searchablePath("кадр.png"));
  assert.ok(!searchablePath("док.pdf"));
  assert.ok(!searchablePath("данные.json"));
  assert.ok(!searchablePath("без расширения"));
  assert.ok(!searchablePath(""));
  assert.ok(!searchablePath(".obsidian/настройка.md"));
  assert.ok(!searchablePath(".hidden/a.md"));
  assert.ok(!searchablePath("a/.git/b.md"));
  assert.ok(!searchablePath(".md"));
});

test("searchablePath учитывает префикс папки", () => {
  assert.ok(searchablePath("папка/файл.md", "папка"));
  assert.ok(searchablePath("папка/подпапка/файл.md", "папка"));
  assert.ok(!searchablePath("папка2/файл.md", "папка"));
  assert.ok(!searchablePath("старая.md", "папка"));
  assert.ok(searchablePath("заметка.md", "заметка.md"));
  assert.ok(!searchablePath("папка", "папка"));
  assert.ok(searchablePath("anything.md", ""));
  assert.ok(searchablePath("anything.md"));
});

test("searchInText ищет подстроку без учёта регистра", () => {
  const text = "Первая строка\nВторая СТРОКА\nтретья\n";
  const found = searchInText("a.md", text, "строка", SEARCH_MATCH_LIMIT);
  assert.deepEqual(found.hits.map((hit) => hit.line), [1, 2]);
  assert.equal(found.hits[0].text, "Первая строка");
  assert.equal(found.hits[1].path, "a.md");
  assert.equal(found.truncated, false);
  const latin = searchInText("a.md", "Hello World\nsecond line", "wOrLd", 10);
  assert.deepEqual(latin.hits.map((hit) => hit.line), [1]);
  const limited = searchInText("a.md", text, "строка", 1);
  assert.equal(limited.hits.length, 1);
  assert.equal(limited.truncated, true);
});

test("searchInText не помечает обрезку, когда совпадений ровно по лимит", () => {
  const text = "нашлось одно\nбез совпадения\nнашлось два\n";
  const exact = searchInText("a.md", text, "нашлось", 2);
  assert.equal(exact.hits.length, 2);
  assert.equal(exact.truncated, false);
  const over = searchInText("a.md", text, "нашлось", 1);
  assert.equal(over.hits.length, 1);
  assert.equal(over.truncated, true);
});

test("обрезка строки не разрывает суррогатную пару", () => {
  const cut = searchInText("a.md", "а".repeat(199) + "😀хвост", "хвост", SEARCH_MATCH_LIMIT);
  assert.equal(cut.hits[0].text, "а".repeat(199) + "…");
  const whole = searchInText("a.md", "а".repeat(198) + "😀хвост", "хвост", SEARCH_MATCH_LIMIT);
  assert.equal(whole.hits[0].text, "а".repeat(198) + "😀…");
});

test("searchInText сжимает пробелы и режет длинные строки", () => {
  const spaces = searchInText("a.md", "а\t\tб   в\nдругая строка", "б", SEARCH_MATCH_LIMIT);
  assert.equal(spaces.hits[0].text, "а б в");
  const long = searchInText("a.md", "д".repeat(300), "д", SEARCH_MATCH_LIMIT);
  assert.equal(long.hits[0].text, "д".repeat(SEARCH_LINE_LIMIT) + "…");
  assert.equal(long.hits[0].text.length, SEARCH_LINE_LIMIT + 1);
});

test("formatSearchHits отдаёт путь, номер строки и текст", () => {
  assert.equal(formatSearchHits("запрос", { hits: [], truncated: false }), "ничего не найдено: запрос");
  assert.equal(formatSearchHits("запрос", { hits: [], truncated: false, unreadable: 2 }), "ничего не найдено: запрос\n(не читался 2 файлов)");
  const full = formatSearchHits("запрос", {
    hits: [
      { path: "a.md", line: 1, text: "раз" },
      { path: "b.md", line: 12, text: "два" },
    ],
    truncated: false,
  });
  assert.equal(full, "a.md:1: раз\nb.md:12: два");
  const cut = formatSearchHits("запрос", { hits: [{ path: "a.md", line: 1, text: "раз" }], truncated: true });
  assert.equal(cut, "a.md:1: раз\n(обрезано: показаны 1 совпадений)");
});

test("formatSearchHits режет вывод по лимиту символов", () => {
  const hits = [];
  for (let index = 0; index < 40; index++) hits.push({ path: "файл.md", line: index + 1, text: "д".repeat(SEARCH_LINE_LIMIT) });
  const out = formatSearchHits("запрос", { hits, truncated: false });
  const lines = out.split("\n");
  const mark = lines[lines.length - 1];
  assert.match(mark, /^\(обрезано: показаны \d+ совпадений\)$/);
  const shown = lines.slice(0, -1).join("\n");
  assert.ok(shown.length <= SEARCH_OUTPUT_LIMIT);
  const count = Number(mark.match(/показаны (\d+)/)?.[1]);
  assert.equal(count, lines.length - 1);
  assert.ok(count < hits.length);
});

test("одна огромная строка не даёт пустой ответ", () => {
  const out = formatSearchHits("запрос", { hits: [{ path: "a.md", line: 1, text: "x".repeat(SEARCH_OUTPUT_LIMIT + 100) }], truncated: false });
  const lines = out.split("\n");
  assert.equal(lines[0].length, SEARCH_OUTPUT_LIMIT);
  assert.ok(lines[0].endsWith("…"));
  assert.match(lines[1], /^\(обрезано: показаны 1 совпадений\)$/);
});