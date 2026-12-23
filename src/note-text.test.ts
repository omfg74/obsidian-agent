import assert from "node:assert/strict";
import test from "node:test";
import { LINE_RANGE_LIMIT, NOTE_CHUNK, appendNote, sliceLines, sliceNote } from "./note-text.ts";

test("короткая заметка читается целиком", () => {
  assert.equal(sliceNote("Было так.", 0), "Было так.");
});

test("длинная заметка читается кусками", () => {
  const text = "а".repeat(NOTE_CHUNK) + "ббббб";
  const first = sliceNote(text, 0);
  assert.equal(first, "фрагмент 0-" + NOTE_CHUNK + " из " + text.length + ". Дальше читай с offset " + NOTE_CHUNK + ".\n" + "а".repeat(NOTE_CHUNK));
  const second = sliceNote(text, NOTE_CHUNK);
  assert.equal(second, "фрагмент " + NOTE_CHUNK + "-" + text.length + " из " + text.length + ".\nббббб");
});

test("offset за концом заметки — ошибка", () => {
  assert.throws(() => sliceNote("абв", 3), /за концом заметки/);
  assert.throws(() => sliceNote("абв", 4), /за концом заметки/);
  assert.throws(() => sliceNote("абв", -1), /целым числом/);
  assert.throws(() => sliceNote("абв", 1.5), /целым числом/);
});

test("sliceLines читает диапазон строк", () => {
  const text = "первая\nвторая\nтретья";
  assert.equal(sliceLines(text, 2, 3), "строки 2-3 из 3\nвторая\nтретья");
  assert.equal(sliceLines(text, 3), "строки 3-3 из 3\nтретья");
  assert.equal(sliceLines(text, undefined, 2), "строки 1-2 из 3\nпервая\nвторая");
  assert.equal(sliceLines(text, 2, 99), "строки 2-3 из 3\nвторая\nтретья");
  assert.equal(sliceLines(text), text);
  assert.equal(sliceLines(text, undefined, undefined), text);
});

test("sliceLines считает строки как split, завершающий перевод строки даёт пустую строку", () => {
  assert.equal(sliceLines("a\nb\n", 2), "строки 2-3 из 3\nb\n");
  assert.equal(sliceLines("a\nb\n", 3), "строки 3-3 из 3\n");
  assert.throws(() => sliceLines("", 1), /строка 1 за концом заметки \(0 строк\)/);
  assert.throws(() => sliceLines("", undefined, 2), /строка 1 за концом заметки \(0 строк\)/);
});

test("sliceLines ошибки границ", () => {
  assert.throws(() => sliceLines("абв", 0), /startLine должен быть целым числом от 1/);
  assert.throws(() => sliceLines("абв", 1.5), /startLine должен быть целым числом от 1/);
  assert.throws(() => sliceLines("абв", undefined, 0), /endLine должен быть целым числом от 1/);
  assert.throws(() => sliceLines("абв", undefined, 2.5), /endLine должен быть целым числом от 1/);
  assert.throws(() => sliceLines("абв", 2, 1), /endLine меньше startLine/);
  assert.throws(() => sliceLines("а\nб\nв", 4), /строка 4 за концом заметки \(3 строк\)/);
});

test("sliceLines не отдаёт больше 1000 строк за раз", () => {
  const long = Array.from({ length: 1500 }, (_, index) => "строка " + index).join("\n");
  assert.throws(() => sliceLines(long, 1, 1001), /не больше 1000 строк за раз/);
  assert.throws(() => sliceLines(long, undefined, 1200), /не больше 1000 строк за раз/);
  assert.equal(sliceLines(long, 1, 1000), "строки 1-1000 из 1500\n" + Array.from({ length: 1000 }, (_, index) => "строка " + index).join("\n"));
  assert.equal(sliceLines(long, 100), "строки 100-1099 из 1500\n" + Array.from({ length: LINE_RANGE_LIMIT }, (_, index) => "строка " + (99 + index)).join("\n"));
  assert.equal(sliceLines(long, 600), "строки 600-1500 из 1500\n" + Array.from({ length: 901 }, (_, index) => "строка " + (599 + index)).join("\n"));
});

test("дописывает в конец и под заголовок", () => {
  assert.equal(appendNote("Было так.", "Ещё."), "Было так.\n\nЕщё.\n");
  assert.equal(appendNote("", "Ещё."), "Ещё.\n");
  const note = "# День\n\n- утро\n\n# Следующий\nхвост";
  assert.equal(appendNote(note, "- вечер", "День"), "# День\n\n- утро\n\n- вечер\n\n# Следующий\nхвост");
  assert.equal(appendNote("# День", "- вечер", "## День"), "# День\n\n- вечер\n");
});

test("заголовок внутри кода не считается, следующий раздел не режется", () => {
  const note = "# День\n\n```\n# День\n```\n\nтекст\n\n## Мелочь\n\nпункт\n\n# Следующий";
  const next = appendNote(note, "добавка", "День");
  assert.equal(next, "# День\n\n```\n# День\n```\n\nтекст\n\n## Мелочь\n\nпункт\n\nдобавка\n\n# Следующий");
});

test("нет заголовка, их несколько или нечего дописывать", () => {
  assert.throws(() => appendNote("# День\n", "x", "Ночь"), /нет заголовка Ночь/);
  assert.throws(() => appendNote("# День\n\n# День\n", "x", "День"), /несколько заголовков День/);
  assert.throws(() => appendNote("текст", "  "), /нечего дописывать/);
  assert.throws(() => appendNote("текст", "x", "   "), /пустой заголовок/);
  assert.equal(appendNote("# День\n", "x", "День"), "# День\n\nx\n");
});
