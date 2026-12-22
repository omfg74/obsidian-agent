import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "./agent.ts";
import { COMPACT_MIN_CHARS, HIDDEN_PREFIX, compactHistory, hiddenToolResult, historySize, splitTurns, trimHistory } from "./history.ts";
import { DEFAULT_HISTORY_KEEP } from "./settings.ts";

function longText(chars: number): string {
  return "х".repeat(chars);
}

function toolMessage(content: string, id: string): ChatMessage {
  return { role: "tool", tool_call_id: id, content };
}

function assistantCalls(count: number): ChatMessage {
  return {
    role: "assistant",
    content: null,
    tool_calls: Array.from({ length: count }, (_, index) => ({
      id: "call-" + index,
      type: "function" as const,
      function: { name: "read_note", arguments: "{}" },
    })),
  };
}

function userMessage(text: string): ChatMessage {
  return { role: "user", content: text };
}

function assistantText(text: string): ChatMessage {
  return { role: "assistant", content: text };
}

/** Ход: user → assistant(tool_calls) → tool ×count → assistant. */
function turn(toolCount: number, toolLength: number): ChatMessage[] {
  const messages: ChatMessage[] = [userMessage("вопрос"), assistantCalls(toolCount)];
  for (let index = 0; index < toolCount; index++) messages.push(toolMessage(longText(toolLength), "call-" + index));
  messages.push(assistantText("ответ"));
  return messages;
}

test("compactHistory сворачивает старые длинные результаты и сохраняет tool_call_id", () => {
  const history: ChatMessage[] = [userMessage("вопрос"), assistantCalls(10)];
  for (let index = 0; index < 10; index++) history.push(toolMessage(longText(2000), "call-" + index));
  history.push(assistantText("готово"));
  const before = JSON.stringify(history);
  const result = compactHistory(history, 6);
  assert.equal(result.compacted, 4);
  const tools = result.history.filter((message) => message.role === "tool");
  assert.equal(tools.length, 10);
  for (let index = 0; index < 4; index++) {
    assert.equal(tools[index].content, hiddenToolResult(2000));
    assert.ok(tools[index].content.startsWith(HIDDEN_PREFIX));
  }
  for (let index = 4; index < 10; index++) assert.equal(tools[index].content, longText(2000));
  // Пары не сломаны: id и role на своих местах, остальные сообщения целы.
  for (let index = 0; index < 10; index++) assert.equal(tools[index].tool_call_id, "call-" + index);
  assert.equal(result.history[0], history[0]);
  assert.equal(result.history[result.history.length - 1].content, "готово");
  assert.equal(result.history[1].tool_calls?.length, 10);
  assert.ok(result.savedChars > 0);
  // Исходный массив и объекты не мутированы.
  assert.equal(JSON.stringify(history), before);
});

test("compactHistory savedChars равен разнице длин", () => {
  const history = [toolMessage(longText(1500), "a"), toolMessage(longText(1500), "b"), toolMessage(longText(1500), "c"), toolMessage(longText(1500), "d")];
  const result = compactHistory(history, 0);
  const expectedSaved = history.reduce((sum, message) => {
    const text = message.content as string;
    return sum + (text.length >= COMPACT_MIN_CHARS ? text.length - hiddenToolResult(text.length).length : 0);
  }, 0);
  assert.equal(result.compacted, 4);
  assert.equal(result.savedChars, expectedSaved);
});

test("compactHistory не трогает короткие результаты", () => {
  const history = [toolMessage("короткий", "a"), toolMessage("тоже короткий", "b")];
  const result = compactHistory(history, 0);
  assert.equal(result.compacted, 0);
  assert.equal(result.savedChars, 0);
  assert.equal(result.history[0].content, "короткий");
  assert.equal(result.history[1].content, "тоже короткий");
});

test("compactHistory идемпотентен", () => {
  const history = turn(8, 1500);
  const first = compactHistory(history, 2);
  assert.ok(first.compacted > 0);
  const second = compactHistory(first.history, 2);
  assert.equal(second.compacted, 0);
  assert.equal(second.savedChars, 0);
  assert.deepEqual(second.history, first.history);
});

test("compactHistory keep=0 сворачивает все длинные результаты", () => {
  const history = turn(3, COMPACT_MIN_CHARS);
  const result = compactHistory(history, 0);
  assert.equal(result.compacted, 3);
  for (const message of result.history) {
    if (message.role === "tool") assert.equal(message.content, hiddenToolResult(COMPACT_MIN_CHARS));
  }
});

test("compactHistory keep больше числа результатов ничего не меняет", () => {
  const history = turn(3, 5000);
  const result = compactHistory(history, 50);
  assert.equal(result.compacted, 0);
  assert.deepEqual(result.history, history);
});

test("compactHistory битый keep заменяется значением по умолчанию", () => {
  const history = turn(8, 2000);
  const broken = compactHistory(history, -1);
  const fractional = compactHistory(history, 2.5);
  const fallback = compactHistory(history, DEFAULT_HISTORY_KEEP);
  assert.deepEqual(broken.history, fallback.history);
  assert.equal(broken.compacted, fallback.compacted);
  assert.deepEqual(fractional.history, fallback.history);
});

test("compactHistory не трогает не-tool сообщения и user с картинкой", () => {
  const image: ChatMessage = { role: "user", content: [{ type: "text", text: "смотри" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] };
  const history: ChatMessage[] = [
    userMessage("вопрос"),
    assistantCalls(1),
    toolMessage(longText(2000), "call-0"),
    image,
    assistantText("готово"),
  ];
  const result = compactHistory(history, 0);
  assert.equal(result.compacted, 1);
  assert.deepEqual(result.history[3], image);
  assert.equal(result.history[4].content, "готово");
});

test("hiddenToolResult содержит длину и подсказку", () => {
  const text = hiddenToolResult(1234);
  assert.equal(text, "результат инструмента скрыт (1234 символов). Если результат снова нужен, вызови инструмент ещё раз.");
});

test("splitTurns: пустая история — пустой массив", () => {
  assert.deepEqual(splitTurns([]), []);
});

test("splitTurns: обычный диалог делится по user", () => {
  const history = [userMessage("a"), assistantText("b"), userMessage("c"), assistantText("d")];
  const turns = splitTurns(history);
  assert.equal(turns.length, 2);
  assert.deepEqual(turns[0], [history[0], history[1]]);
  assert.deepEqual(turns[1], [history[2], history[3]]);
});

test("splitTurns: tool_calls + tool + user с картинкой — один ход", () => {
  const history = [userMessage("вопрос"), assistantCalls(1), toolMessage("результат", "call-0"), { role: "user", content: [{ type: "text", text: "смотри" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] }, assistantText("готово")];
  const turns = splitTurns(history);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0], history);
});

test("splitTurns: user после assistant с пустым tool_calls — новый ход", () => {
  const emptyCalls: ChatMessage = { role: "assistant", content: null, tool_calls: [] };
  const history = [userMessage("a"), emptyCalls, userMessage("b")];
  const turns = splitTurns(history);
  assert.equal(turns.length, 2);
  assert.deepEqual(turns[1], [history[2]]);
});

test("splitTurns: два user подряд после ошибки — два хода", () => {
  const history = [userMessage("a"), assistantText("ошибка"), userMessage("б"), userMessage("в")];
  const turns = splitTurns(history);
  assert.equal(turns.length, 3);
  assert.deepEqual(turns[2], [history[3]]);
});

test("splitTurns: несколько ходов с инструментами сохраняют границы", () => {
  const history = [...turn(2, 100), ...turn(1, 100)];
  const turns = splitTurns(history);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].length, 5);
  assert.equal(turns[1].length, 4);
  // Плоская склейка равна исходной истории.
  assert.deepEqual(turns.reduce<ChatMessage[]>((all, item) => all.concat(item), []), history);
});

test("splitTurns: вход не мутирован", () => {
  const history = [...turn(2, 100), ...turn(1, 100)];
  const before = JSON.stringify(history);
  splitTurns(history);
  assert.equal(JSON.stringify(history), before);
});

test("historySize считает сумму длин JSON", () => {
  const history = [userMessage("abc")];
  assert.equal(historySize(history), JSON.stringify(history[0]).length);
  assert.equal(historySize([]), 0);
});

test("trimHistory: короткая история не меняется", () => {
  const history = turn(2, 100);
  const result = trimHistory(history, 1_000_000);
  assert.equal(result.droppedTurns, 0);
  assert.equal(result.history, history);
});

test("trimHistory: отбрасывает самые старые целые ходы", () => {
  const first = turn(1, 5000);
  const second = turn(1, 5000);
  const history = [...first, ...second];
  // Один ход больше лимита, но отбросить можно только старый: остаётся второй.
  const oneTurnSize = historySize(second);
  const result = trimHistory(history, oneTurnSize);
  assert.equal(result.droppedTurns, 1);
  assert.deepEqual(result.history, second);
});

test("trimHistory: последний ход остаётся даже если он больше лимита", () => {
  const history = [...turn(1, 100), ...turn(1, 5000)];
  const result = trimHistory(history, 10);
  assert.equal(result.droppedTurns, 1);
  assert.deepEqual(result.history, turn(1, 5000));
});

test("trimHistory: один ход больше лимита — исходный массив как есть", () => {
  const history = turn(1, 5000);
  const result = trimHistory(history, 10);
  assert.equal(result.droppedTurns, 0);
  // По плану шаг 2: не больше одного хода — вернуть исходный массив, а не копию.
  assert.equal(result.history, history);
});

test("trimHistory: пары assistant(tool_calls) и tool не разрываются", () => {
  const history = [...turn(3, 3000), ...turn(3, 3000), ...turn(3, 3000)];
  const result = trimHistory(history, historySize(turn(3, 3000)) * 2);
  assert.ok(result.droppedTurns >= 1);
  // В оставшейся истории каждый assistant с вызовами имеет ответы tool после себя.
  const ids = new Set<string>();
  for (const message of result.history) {
    if (message.role === "assistant" && message.tool_calls) {
      for (const call of message.tool_calls) ids.add(call.id);
    }
    if (message.role === "tool") assert.ok(ids.has(message.tool_call_id ?? ""), "tool без пары: " + message.tool_call_id);
  }
  // Остаток начинается с целого хода (user), а не с середины серии.
  assert.equal(result.history[0].role, "user");
  assert.deepEqual(result.history, history.slice(history.length - result.history.length));
});

test("trimHistory: пустая история", () => {
  const result = trimHistory([], 100);
  assert.equal(result.droppedTurns, 0);
  assert.deepEqual(result.history, []);
});

test("trimHistory: вход не мутирован", () => {
  const history = [...turn(1, 5000), ...turn(1, 5000)];
  const before = JSON.stringify(history);
  trimHistory(history, historySize(turn(1, 5000)));
  assert.equal(JSON.stringify(history), before);
});

test("trimHistory: свёрнутая заглушка считается обычным сообщением", () => {
  const history = turn(2, 2000);
  const compacted = compactHistory(history, 0);
  assert.ok(historySize(compacted.history) < historySize(history));
  const trimmed = trimHistory(compacted.history, historySize(compacted.history));
  assert.equal(trimmed.droppedTurns, 0);
});