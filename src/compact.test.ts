import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "./agent.ts";
import { COMPACT_KEEP_TURNS, MAX_SUMMARY_INPUT_CHARS, chunkTranscript, compactHistoryWithModel, needsCompaction, splitForSummary, summaryRequestMessages, transcriptForSummary } from "./compact.ts";

function turn(text: string): ChatMessage[] {
  return [{ role: "user", content: text }, { role: "assistant", content: "ответ" }];
}

function threeTurns(): ChatMessage[] {
  return [...turn("первый"), ...turn("второй"), ...turn("третий")];
}

test("автосжатие включается от 80% известного окна и когда есть что сворачивать", () => {
  const history = threeTurns();
  assert.equal(needsCompaction(null, 1000, history), false);
  assert.equal(needsCompaction(900, null, history), false);
  assert.equal(needsCompaction(900, 0, history), false);
  assert.equal(needsCompaction(799, 1000, history), false);
  assert.equal(needsCompaction(800, 1000, history), true);
  assert.equal(needsCompaction(1200, 1000, history), true);
  // два хода при keepTurns 2 сворачивать нечего
  const short = [...turn("первый"), ...turn("второй")];
  assert.equal(needsCompaction(900, 1000, short), false);
  assert.equal(needsCompaction(900, 1000, short, 1), true);
});

test("splitForSummary держит ход с tool_calls и картинкой одним ходом", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "первый" },
    { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "view_image", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "1", content: "картинка" },
    { role: "user", content: [{ type: "text", text: "смотри" }, { type: "image_url", image_url: { url: "data:image/png;base64,x" } }] },
    { role: "assistant", content: "готово" },
    { role: "user", content: "второй" },
    { role: "assistant", content: "ответ" },
    { role: "user", content: "третий" },
    { role: "assistant", content: "ответ" },
  ];
  const before = JSON.stringify(history);
  const split = splitForSummary(history, 2);
  assert.ok(split);
  assert.deepEqual(split.older, [history[0], history[1], history[2], history[3], history[4]]);
  assert.deepEqual(split.recent, [history[5], history[6], history[7], history[8]]);
  assert.equal(JSON.stringify(history), before);
  // один ход и пустая история сворачивать нечего
  assert.equal(splitForSummary(history.slice(0, 5), 2), null);
  assert.equal(splitForSummary([], 2), null);
});

test("некорректный keepTurns заменяется значением по умолчанию", () => {
  const history = threeTurns();
  const expected = splitForSummary(history, COMPACT_KEEP_TURNS);
  assert.deepEqual(splitForSummary(history, 0), expected);
  assert.deepEqual(splitForSummary(history, -3), expected);
  assert.deepEqual(splitForSummary(history, 1.5), expected);
});

test("расшифровка форматирует роли, картинки и обрезает длинное", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "поправь заметку" },
    { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "write_note", arguments: "x".repeat(600) } }] },
    { role: "tool", tool_call_id: "1", content: "y".repeat(2500) },
    { role: "user", content: [{ type: "text", text: "вот картинка" }, { type: "image_url", image_url: { url: "data:image/png;base64,x" } }] },
    { role: "assistant", content: "сделал" },
    { role: "system", content: "системное" },
  ];
  const text = transcriptForSummary(history);
  assert.ok(text.includes("Пользователь: поправь заметку"));
  assert.ok(text.includes("Ассистент: (без текста)"));
  assert.ok(text.includes("Пользователь: вот картинка [картинка]"));
  assert.ok(text.includes("Ассистент: сделал"));
  assert.ok(!text.includes("системное"));
  const lines = text.split("\n");
  const callLine = lines.find((line) => line.startsWith("[вызов инструмента write_note]")) ?? "";
  assert.ok(callLine);
  // аргумент обрезан до 500 символов с пометкой
  assert.ok(callLine.includes("…(обрезано)"));
  assert.ok(!callLine.includes("x".repeat(501)));
  // результат инструмента обрезан до 2000 символов с пометкой
  const toolLine = lines.find((line) => line.startsWith("Результат инструмента:")) ?? "";
  assert.ok(toolLine);
  assert.ok(toolLine.includes("…(обрезано)"));
  assert.ok(!toolLine.includes("y".repeat(2001)));
});

test("огромный текстовый блок пользователя тоже обрезается", () => {
  const text = transcriptForSummary([{ role: "user", content: "z".repeat(3000) }]);
  assert.ok(text.includes("…(обрезано)"));
  assert.ok(!text.includes("z".repeat(2001)));
});

test("chunkTranscript режет по строкам и не теряет текст", () => {
  assert.deepEqual(chunkTranscript("", 100), []);
  assert.deepEqual(chunkTranscript("короткий", 100), ["короткий"]);
  assert.deepEqual(chunkTranscript("abc", 3), ["abc"]);
  const lines = Array.from({ length: 100 }, (_, index) => "строка " + index);
  const chunks = chunkTranscript(lines.join("\n"), 100);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 100);
    assert.notEqual(chunk, "");
  }
  assert.equal(chunks.join("\n"), lines.join("\n"));
});

test("chunkTranscript отвергает нулевой и дробный лимит", () => {
  assert.throws(() => chunkTranscript("текст", 0), /целым числом/);
  assert.throws(() => chunkTranscript("текст", -1), /целым числом/);
  assert.throws(() => chunkTranscript("текст", 2.5), /целым числом/);
  assert.throws(() => chunkTranscript("", 0), /целым числом/);
});

test("строка длиннее лимита режется на куски", () => {
  assert.deepEqual(chunkTranscript("a".repeat(250), 100), ["a".repeat(100), "a".repeat(100), "a".repeat(50)]);
  // длинная строка в середине: соседние строки остаются краями, куски строки
  // идут подряд и в сумме покрывают её целиком
  const chunks = chunkTranscript("ab\n" + "c".repeat(250) + "\nij", 5);
  assert.equal(chunks[0], "ab");
  assert.equal(chunks[chunks.length - 1], "ij");
  assert.equal(chunks.slice(1, -1).join(""), "c".repeat(250));
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 5);
    assert.notEqual(chunk, "");
  }
});

test("запрос сжатия включает старый конспект и новые сообщения", () => {
  const withOld = summaryRequestMessages("старый конспект", "новые сообщения");
  assert.equal(withOld.length, 2);
  assert.equal(withOld[0].role, "system");
  assert.equal(typeof withOld[0].content, "string");
  assert.ok((withOld[0].content as string).length > 0);
  assert.equal(withOld[1].role, "user");
  const text = withOld[1].content as string;
  assert.ok(text.includes("Уже есть конспект:\nстарый конспект"));
  assert.ok(text.includes("Новые сообщения для добавления в конспект:\nновые сообщения"));
  // пустой старый конспект не добавляет заголовок
  const fresh = summaryRequestMessages("   ", "новые сообщения");
  const freshText = fresh[1].content as string;
  assert.ok(!freshText.includes("Уже есть конспект"));
  assert.ok(freshText.endsWith("Новые сообщения для добавления в конспект:\nновые сообщения"));
});

test("compactHistoryWithModel сжимает один чанк за один запрос", async () => {
  const calls: ChatMessage[][] = [];
  const result = await compactHistoryWithModel({
    history: threeTurns(),
    existingSummary: "",
    keepTurns: 2,
    summarize: async (messages) => {
      calls.push(messages);
      return " конспект ";
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(result.summary, "конспект");
  assert.equal(result.recent.length, 4);
  assert.equal(result.removed, 2);
});

test("длинная расшифровка идёт чанками, конспект накапливается", async () => {
  // ответ ассистента не обрезается: 40 ходов дают расшифровку больше 60 000
  const history: ChatMessage[] = [];
  for (let index = 0; index < 40; index++) {
    history.push({ role: "user", content: "вопрос " + index });
    history.push({ role: "assistant", content: "a".repeat(3000) });
  }
  const userTexts: string[] = [];
  const steps: { chunk: number; chunks: number }[] = [];
  const result = await compactHistoryWithModel({
    history,
    existingSummary: "",
    keepTurns: 2,
    summarize: async (messages) => {
      userTexts.push(String(messages[1].content));
      return "конспект " + (userTexts.length);
    },
    onStep: (info) => steps.push(info),
  });
  assert.ok(userTexts.length >= 2);
  assert.equal(userTexts.length, steps.length);
  // в первый чанк старого конспекта нет, остальные начинают с накопленного
  assert.ok(!userTexts[0].includes("Уже есть конспект"));
  for (let index = 1; index < userTexts.length; index++) {
    assert.ok(userTexts[index].startsWith("Уже есть конспект:\nконспект " + index + "\n\n"));
  }
  assert.equal(result.summary, "конспект " + userTexts.length);
  assert.equal(steps[0].chunk, 1);
  assert.equal(steps[0].chunks, userTexts.length);
  assert.equal(steps[steps.length - 1].chunk, userTexts.length);
  // расшифровка укладывается в лимит одного чанка
  for (const text of userTexts) {
    const part = text.split("Новые сообщения для добавления в конспект:\n")[1] ?? "";
    assert.ok(part.length <= MAX_SUMMARY_INPUT_CHARS);
  }
});

test("старый конспект попадает в первый запрос и дальше накапливается", async () => {
  // 40 ходов дают несколько чанков; в первый запрос уходит existingSummary
  const history: ChatMessage[] = [];
  for (let index = 0; index < 40; index++) {
    history.push({ role: "user", content: "вопрос " + index });
    history.push({ role: "assistant", content: "a".repeat(3000) });
  }
  const userTexts: string[] = [];
  const result = await compactHistoryWithModel({
    history,
    existingSummary: "старый конспект",
    keepTurns: 2,
    summarize: async (messages) => {
      userTexts.push(String(messages[1].content));
      return "новый " + (userTexts.length);
    },
  });
  assert.ok(userTexts.length >= 2);
  assert.ok(userTexts[0].includes("Уже есть конспект:\nстарый конспект"));
  for (let index = 1; index < userTexts.length; index++) {
    assert.ok(userTexts[index].startsWith("Уже есть конспект:\nновый " + index + "\n\n"));
  }
  assert.equal(result.summary, "новый " + userTexts.length);
});

test("пустой конспект модели — ошибка", async () => {
  await assert.rejects(
    compactHistoryWithModel({
      history: threeTurns(),
      existingSummary: "",
      keepTurns: 2,
      summarize: async () => "   ",
    }),
    /модель вернула пустой конспект/,
  );
});

test("стоп до и после summarize прерывает сжатие", async () => {
  await assert.rejects(
    compactHistoryWithModel({
      history: threeTurns(),
      existingSummary: "",
      keepTurns: 2,
      summarize: async () => "конспект",
      shouldStop: () => true,
    }),
    /остановлено/,
  );
  let summarized = false;
  await assert.rejects(
    compactHistoryWithModel({
      history: threeTurns(),
      existingSummary: "",
      keepTurns: 2,
      summarize: async () => {
        summarized = true;
        return "конспект";
      },
      shouldStop: () => summarized,
    }),
    /остановлено/,
  );
});

test("ошибка summarize пробрасывается, исходная история не меняется", async () => {
  const history = threeTurns();
  const before = JSON.stringify(history);
  await assert.rejects(
    compactHistoryWithModel({
      history,
      existingSummary: "старый",
      keepTurns: 2,
      summarize: async () => {
        throw new Error("модель упала");
      },
    }),
    /модель упала/,
  );
  assert.equal(JSON.stringify(history), before);
});

test("нечего сжимать: один ход или пустая история", async () => {
  const summarize = async () => "конспект";
  await assert.rejects(
    compactHistoryWithModel({ history: [...turn("первый")], existingSummary: "", keepTurns: 2, summarize }),
    /нечего сжимать/,
  );
  await assert.rejects(
    compactHistoryWithModel({ history: [], existingSummary: "", keepTurns: 1, summarize }),
    /нечего сжимать/,
  );
});