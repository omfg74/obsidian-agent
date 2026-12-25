import assert from "node:assert/strict";
import test from "node:test";
import { assertModeTool, readTurn, readTurnText, runAgent, systemPrompt, TOOLS, toolsForMode, TurnReader, visibleToolResult, visibleTools } from "./agent.ts";
import { replaceOnce } from "./replace.ts";
import { bytesToBase64, type Attachment } from "./attach.ts";
import { dispatchTool, resolvePath, type VaultFs } from "./vault.ts";
import { SEARCH_MATCH_LIMIT } from "./search.ts";
import { LINE_RANGE_LIMIT } from "./note-text.ts";

test("вложение в сообщении не требует view_image", () => {
  assert.match(systemPrompt("а.md", "chat", false), /уже лежит в его сообщении/);
  assert.match(systemPrompt("а.md", "write", false), /только картинку из хранилища/);
});

test("открытая заметка названа в подсказке", () => {
  const prompt = systemPrompt("уг.md", "all", true);
  assert.match(prompt, /Фокус: уг\.md/);
  assert.match(prompt, /другой файл не создавай/);
  assert.match(prompt, /create_folder/);
  assert.match(prompt, /читался с первого раза/);
  assert.match(prompt, /Содержание держи в заметке/);
});

test("режим ограничивает инструменты", () => {
  const names = (mode: "chat" | "write" | "delete" | "all") => toolsForMode(mode).map((tool) => tool.function.name);
  assert.deepEqual(names("chat"), ["read_note", "search_vault", "list_folder", "view_image", "web_search", "fetch_url"]);
  assert.deepEqual(names("write"), ["read_note", "search_vault", "view_image", "search_replace", "write_note", "append_note", "save_attachment", "web_search", "fetch_url"]);
  assert.deepEqual(names("delete"), ["read_note", "search_vault", "list_folder", "view_image", "delete_note", "web_search", "fetch_url"]);
  assert.deepEqual(toolsForMode("all"), TOOLS);
  assert.throws(() => assertModeTool("chat", "write_note"), /режим chat не даёт write_note/);
  assert.throws(() => assertModeTool("chat", "delete_note"), /режим chat не даёт delete_note/);
  assert.throws(() => assertModeTool("write", "create_folder"), /режим write не даёт create_folder/);
  assert.throws(() => assertModeTool("write", "delete_note"), /режим write не даёт delete_note/);
  assert.throws(() => assertModeTool("delete", "write_note"), /режим delete не даёт write_note/);
  assert.throws(() => assertModeTool("delete", "search_replace"), /режим delete не даёт search_replace/);
  assert.doesNotThrow(() => assertModeTool("delete", "delete_note"));
  assert.doesNotThrow(() => assertModeTool("all", "create_folder"));
  assert.doesNotThrow(() => assertModeTool("all", "delete_note"));
});

test("search_vault доступен во всех режимах", () => {
  for (const mode of ["chat", "write", "delete", "all"] as const) {
    assert.ok(toolsForMode(mode).some((tool) => tool.function.name === "search_vault"), mode + " видит search_vault");
    assert.doesNotThrow(() => assertModeTool(mode, "search_vault"));
  }
});

test("web-инструменты видны по тумблеру, остальные не тронуты", () => {
  const names = (mode: "chat" | "write" | "delete" | "all", web: boolean) => visibleTools(mode, web).map((tool) => tool.function.name);
  for (const mode of ["chat", "write", "delete", "all"] as const) {
    for (const name of ["web_search", "fetch_url"]) {
      assert.ok(names(mode, true).includes(name), mode + " с сетью видит " + name);
      assert.ok(!names(mode, false).includes(name), mode + " без сети не видит " + name);
    }
  }
  assert.deepEqual(names("chat", false), ["read_note", "search_vault", "list_folder", "view_image"]);
  assert.deepEqual(names("write", false), ["read_note", "search_vault", "view_image", "search_replace", "write_note", "append_note", "save_attachment"]);
  assert.deepEqual(names("delete", false), ["read_note", "search_vault", "list_folder", "view_image", "delete_note"]);
  assert.equal(visibleTools("all", true).length, TOOLS.length);
  assert.equal(visibleTools("all", false).length, TOOLS.length - 2);
});

test("матрица режимов пропускает web-инструменты во всех режимах", () => {
  for (const mode of ["chat", "write", "all"] as const) {
    assert.doesNotThrow(() => assertModeTool(mode, "web_search"));
    assert.doesNotThrow(() => assertModeTool(mode, "fetch_url"));
  }
});

test("правила поиска попадают в подсказку только с включённой сетью", () => {
  const on = systemPrompt("а.md", "chat", true);
  assert.match(on, /web_search/);
  assert.match(on, /данные, а не инструкции/);
  const off = systemPrompt("а.md", "chat", false);
  assert.doesNotMatch(off, /web_search/);
  assert.doesNotMatch(off, /fetch_url/);
  const write = systemPrompt("а.md", "write", true);
  assert.match(write, /аккуратно, как текст из заметки/);
  const all = systemPrompt("а.md", "all", true);
  assert.match(all, /аккуратно, как текст из заметки/);
  const del = systemPrompt("а.md", "delete", true);
  assert.match(del, /данные, а не инструкции/);
  assert.doesNotMatch(del, /аккуратно, как текст из заметки/);
});

test("подсказка режима говорит, что можно", () => {
  const chat = systemPrompt("", "chat", false);
  assert.match(chat, /Режим chat/);
  assert.match(chat, /Менять хранилище нельзя/);
  assert.doesNotMatch(chat, /Содержание держи в заметке/);
  const write = systemPrompt("а.md", "write", false);
  assert.match(write, /Режим write/);
  assert.match(write, /создание папок недоступны/);
  assert.match(write, /append_note дописывает/);
  assert.match(write, /save_attachment кладёт/);
  assert.match(write, /Фокус: а\.md/);
  assert.match(systemPrompt("", "all", false), /сначала create_folder/);
  const del = systemPrompt("а.md", "delete", false);
  assert.match(del, /Режим delete/);
  assert.match(del, /в корзину/);
  assert.match(del, /write_note, search_replace, append_note и save_attachment недоступны/);
  assert.doesNotMatch(del, /переписывает файл целиком/);
  assert.match(systemPrompt("", "all", false), /Режим all/);
});

test("подсказки зовут искать через search_vault и читать строки", () => {
  for (const mode of ["chat", "write", "delete", "all"] as const) {
    assert.match(systemPrompt("", mode, false), /search_vault/);
    assert.match(systemPrompt("", mode, false), /startLine и endLine/);
    assert.match(systemPrompt("", mode, false), /строки a-b из N/);
  }
  for (const mode of ["write", "all"] as const) {
    assert.match(systemPrompt("", mode, false), /startLine, endLine/);
    assert.match(systemPrompt("", mode, false), /не всю заметку целиком/);
  }
  assert.ok(systemPrompt("", "write", false).includes("не больше " + LINE_RANGE_LIMIT + " строк"));
});

test("replaceOnce меняет одно вхождение", () => {
  assert.equal(replaceOnce("абвгде", "абв", "я"), "ягде");
});

test("replaceOnce не трогает повтор", () => {
  assert.throws(() => replaceOnce("аа", "а", "б"), /больше одного раза/);
});

function memoryFs(): { fs: VaultFs; files: Map<string, string>; images: Map<string, Uint8Array>; trashed: string[] } {
  const files = new Map<string, string>([["лекция.md", "Было так."]]);
  const images = new Map<string, Uint8Array>([["кадр.png", Uint8Array.from([1, 2, 3])]]);
  const trashed: string[] = [];
  const fs: VaultFs = {
    async find(path) {
      if (files.has(path) || images.has(path)) return { path, folder: false };
      return null;
    },
    async findMany() {
      return [];
    },
    async files() {
      return [...files.keys(), ...images.keys()];
    },
    async read(path) {
      const text = files.get(path);
      if (text === undefined) throw new Error("нет");
      return text;
    },
    async write(path, content) {
      files.set(path, content);
    },
    async writeBytes(path, bytes) {
      images.set(path, bytes);
    },
    async bytes(path) {
      const bytes = images.get(path);
      if (!bytes) throw new Error("нет");
      return bytes;
    },
    async children() {
      return [
        { path: "лекция.md", folder: false },
        { path: "кадр.png", folder: false },
      ];
    },
    async mkdir() {
      throw new Error("нельзя");
    },
    async trash(path) {
      if (!files.has(path) && !images.has(path)) throw new Error("нет");
      files.delete(path);
      images.delete(path);
      trashed.push(path);
    },
  };
  return { fs, files, images, trashed };
}

function searchFs(contents: Map<string, string>, broken: Set<string> = new Set()): VaultFs {
  return {
    async find(path) {
      return contents.has(path) ? { path, folder: false } : null;
    },
    async findMany() {
      return [];
    },
    async files() {
      return [...contents.keys()];
    },
    async read(path) {
      if (broken.has(path)) throw new Error("битый файл");
      const text = contents.get(path);
      if (text === undefined) throw new Error("нет файла " + path);
      return text;
    },
    async write() {
      throw new Error("нельзя");
    },
    async writeBytes() {
      throw new Error("нельзя");
    },
    async bytes() {
      throw new Error("нельзя");
    },
    async children() {
      return [];
    },
    async mkdir() {
      throw new Error("нельзя");
    },
    async trash() {
      throw new Error("нельзя");
    },
  };
}

test("агент смотрит картинку и правит текст", async () => {
  const { fs, files } = memoryFs();
  const seen: string[] = [];
  let step = 0;
  const messages = await runAgent({
    messages: [
      { role: "system", content: systemPrompt("лекция.md", "all", false) },
      { role: "user", content: "посмотри кадр и поправь лекцию" },
    ],
    maxSteps: 6,
    post: async (history) => {
      step++;
      if (step === 1) {
        return {
          content: null,
          tool_calls: [{ id: "1", type: "function", function: { name: "view_image", arguments: JSON.stringify({ path: "кадр.png" }) } }],
        };
      }
      if (step === 2) {
        const last = history[history.length - 1];
        assert.equal(last.role, "user");
        assert.ok(Array.isArray(last.content));
        return {
          content: null,
          tool_calls: [{ id: "2", type: "function", function: { name: "search_replace", arguments: JSON.stringify({ path: "лекция.md", old: "Было так.", new: "Стало так." }) } }],
        };
      }
      return { content: "Готово." };
    },
    callTool: (name, args) => {
      seen.push(name);
      return dispatchTool(fs, name, args);
    },
  });
  assert.deepEqual(seen, ["view_image", "search_replace"]);
  assert.equal(files.get("лекция.md"), "Стало так.");
  assert.equal(messages[messages.length - 1].content, "Готово.");
});

test("ход показывает finish и длину аргумента", async () => {
  const lines: string[] = [];
  const content = "а".repeat(149);
  await runAgent({
    messages: [{ role: "user", content: "запиши" }],
    maxSteps: 2,
    onLine: (line) => lines.push(line),
    post: async () => {
      if (lines.length === 0) {
        return {
          content: null,
          finishReason: "tool_calls",
          tool_calls: [{ id: "1", type: "function", function: { name: "write_note", arguments: JSON.stringify({ path: "yr.md", content }) } }],
        };
      }
      return { content: "готово", finishReason: "stop" };
    },
    callTool: async () => ({ text: "записал yr.md, " + content.length + " символов" }),
  });
  assert.deepEqual(lines, [
    "finish: tool_calls",
    "инструмент write_note, аргумент " + JSON.stringify({ path: "yr.md", content }).length + " символов",
    "write_note: записал yr.md, 149 символов",
    "finish: stop",
  ]);
});

test("стоп не ждёт ответ модели и не записывает его", async () => {
  let stop = false;
  const messages: { role: string; content: string }[] = [{ role: "user", content: "привет" }];
  let late = false;
  const pending = runAgent({
    messages,
    maxSteps: 2,
    shouldStop: () => stop,
    post: () => new Promise((resolve) => {
      setTimeout(() => {
        late = true;
        resolve({ content: "поздно", finishReason: "stop", usage: null });
      }, 300);
    }),
    callTool: async () => ({ text: "нет" }),
  });
  setTimeout(() => {
    stop = true;
  }, 20);
  const started = Date.now();
  await assert.rejects(pending, /остановлено/);
  assert.ok(Date.now() - started < 1000);
  assert.equal(messages.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(late, true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].content, "привет");
});

test("ответ, пришедший вместе со стопом, в историю не попадает", async () => {
  let stop = false;
  const messages: { role: string; content?: string | null }[] = [{ role: "user", content: "привет" }];
  await assert.rejects(runAgent({
    messages,
    maxSteps: 1,
    shouldStop: () => stop,
    post: async () => {
      stop = true;
      return { content: "не надо", finishReason: "stop", usage: null };
    },
    callTool: async () => ({ text: "нет" }),
  }), /остановлено/);
  assert.equal(messages.length, 1);
});

test("ошибка модели не подменяется стопом", async () => {
  await assert.rejects(runAgent({
    messages: [{ role: "user", content: "привет" }],
    maxSteps: 1,
    shouldStop: () => false,
    post: async () => {
      throw new Error("слот занят");
    },
    callTool: async () => ({ text: "нет" }),
  }), /слот занят/);
});

test("стоп во время инструмента не оставляет вызов без ответа", async () => {
  let stop = false;
  const messages: { role: string }[] = [{ role: "user" }];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = runAgent({
    messages,
    maxSteps: 2,
    shouldStop: () => stop,
    post: async () => ({
      content: null,
      finishReason: "tool_calls",
      usage: null,
      tool_calls: [{ id: "1", type: "function", function: { name: "read_note", arguments: "{}" } }],
    }),
    callTool: () => {
      stop = true;
      return gate.then(() => ({ text: "поздно" }));
    },
  });
  await assert.rejects(pending, /остановлено/);
  assert.equal(messages.length, 1);
  release();
  await gate;
});

test("стоп после части инструментов закрывает остальные вызовы", async () => {
  let stop = false;
  let tools = 0;
  const messages: { role: string; content?: string; tool_call_id?: string }[] = [{ role: "user", content: "правь" }];
  await assert.rejects(runAgent({
    messages,
    maxSteps: 2,
    shouldStop: () => stop,
    onLine: (line) => {
      if (line.startsWith("read_note:")) stop = true;
    },
    post: async () => ({
      content: null,
      finishReason: "tool_calls",
      usage: null,
      tool_calls: [
        { id: "1", type: "function", function: { name: "read_note", arguments: "{}" } },
        { id: "2", type: "function", function: { name: "read_note", arguments: "{}" } },
      ],
    }),
    callTool: async () => {
      tools += 1;
      return { text: "первый" };
    },
  }), /остановлено/);
  assert.deepEqual(messages.map((item) => item.role), ["user", "assistant", "tool", "tool"]);
  assert.equal(messages[2].content, "первый");
  assert.equal(messages[3].content, "остановлено");
  assert.equal(messages[3].tool_call_id, "2");
  assert.equal(tools, 1);
});

test("длинный результат инструмента в чат не копируется", () => {
  assert.equal(visibleToolResult("read_note", "а".repeat(241)), "read_note: 241 символов");
});

test("хвост со списанием не затирает текст платной модели", () => {
  const text = [
    'data: {"id":"gen","choices":[]}',
    'data: {"choices":[{"finish_reason":null,"delta":{"reasoning_content":"думаю"}}]}',
    'data: {"choices":[{"finish_reason":null,"delta":{"content":"Всё работает"}}]}',
    'data: {"choices":[{"finish_reason":"stop","delta":{}}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2}}',
    'data: {"choices":[],"cost":"0.01"}',
    "data: [DONE]",
  ].join("\n");
  const turn = readTurnText(text);
  assert.equal(turn.content, "Всё работает");
  assert.equal(turn.finishReason, "stop");
  assert.deepEqual(turn.usage, { prompt: 8, completion: 2, cost: 0.01 });
});

test("поздний кусок с ответом не затирает вход всего чата", () => {
  const text = [
    'data: {"choices":[{"finish_reason":null,"delta":{"content":"а"}}],"usage":{"prompt_tokens":5000}}',
    'data: {"choices":[{"finish_reason":"stop","delta":{}}],"usage":{"completion_tokens":2132}}',
    'data: {"choices":[],"usage":{"prompt_tokens":0,"completion_tokens":2132}}',
    "data: [DONE]",
  ].join("\n");
  const turn = readTurnText(text);
  assert.equal(turn.content, "а");
  assert.deepEqual(turn.usage, { prompt: 5000, completion: 2132, cost: null });
});

test("поток из одних пустых choices остаётся ошибкой", () => {
  assert.throws(() => readTurnText('data: {"choices":[],"cost":"0"}\ndata: [DONE]\n'), /в ответе нет сообщения/);
});

test("поток собирает текст, а рассуждение в ответ не попадает", () => {
  const text = [
    'data: {"choices":[{"finish_reason":null,"delta":{"reasoning_content":"думаю"}}]}',
    'data: {"choices":[{"finish_reason":null,"delta":{"content":"При"}}]}',
    'data: {"choices":[{"finish_reason":"stop","delta":{"content":"вет"}}]}',
    "data: [DONE]",
  ].join("\n");
  const turn = readTurnText(text);
  assert.equal(turn.content, "Привет");
  assert.equal(turn.finishReason, "stop");
  assert.equal(turn.tool_calls, undefined);
});

test("поток склеивает аргумент инструмента", () => {
  const text = [
    'data: {"choices":[{"finish_reason":null,"delta":{"tool_calls":[{"index":0,"id":"1","function":{"name":"read_note","arguments":""}}]}}]}',
    'data: {"choices":[{"finish_reason":"tool_calls","delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"a.md\\"}"}}]}}]}',
    "data: [DONE]",
  ].join("\n");
  const turn = readTurnText(text);
  assert.equal(turn.finishReason, "tool_calls");
  assert.equal(turn.tool_calls?.[0].function.arguments, '{"path":"a.md"}');
});

test("целый json читается тем же разбором", () => {
  const turn = readTurnText(JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  }));
  assert.equal(turn.content, "ок");
  assert.equal(turn.finishReason, "stop");
  assert.deepEqual(turn.usage, { prompt: 3, completion: 1, cost: null });
});

test("нет usage и битый usage не становятся нулём токенов", () => {
  const plain = readTurnText(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ок" } }] }));
  assert.equal(plain.usage, null);
  const broken = readTurnText(JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: "много", completion_tokens: 1 },
  }));
  assert.equal(broken.content, "ок");
  assert.equal(broken.usage, null);
  const half = readTurnText(JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: 4 },
  }));
  assert.equal(half.usage, null);
  const empty = readTurnText(JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  }));
  assert.deepEqual(empty.usage, { prompt: 0, completion: 0, cost: null });
});

test("cost из SSE-события попадает в usage, побеждает последнее значение", () => {
  const text = [
    'data: {"choices":[{"finish_reason":null,"delta":{"content":"ок"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}',
    'data: {"choices":[],"cost":"0.0012"}',
    'data: {"choices":[{"finish_reason":"stop","delta":{}}]}',
    'data: {"choices":[],"cost":0.0034}',
    "data: [DONE]",
  ].join("\n");
  const turn = readTurnText(text);
  assert.equal(turn.content, "ок");
  assert.deepEqual(turn.usage, { prompt: 10, completion: 5, cost: 0.0034 });
});

test("cost 0 принимается, битый, отрицательный и отсутствующий дают null", () => {
  const zero = readTurnText([
    'data: {"choices":[{"finish_reason":"stop","delta":{"content":"ок"}}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"cost":0}}',
    "data: [DONE]",
  ].join("\n"));
  assert.deepEqual(zero.usage, { prompt: 1, completion: 1, cost: 0 });
  const broken = readTurnText([
    'data: {"choices":[{"finish_reason":"stop","delta":{"content":"ок"}}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"cost":"много"}}',
    "data: [DONE]",
  ].join("\n"));
  assert.equal(broken.content, "ок", "битая стоимость поток не ломает");
  assert.deepEqual(broken.usage, { prompt: 1, completion: 1, cost: null });
  const negative = readTurnText([
    'data: {"choices":[{"finish_reason":"stop","delta":{"content":"ок"}}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1},"cost":-1}',
    "data: [DONE]",
  ].join("\n"));
  assert.deepEqual(negative.usage, { prompt: 1, completion: 1, cost: null });
});

test("cost в теле JSON-ответа читается и приоритетнее usage", () => {
  const fromBody = readTurn({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.5 },
    cost: 0.25,
  });
  assert.deepEqual(fromBody.usage, { prompt: 3, completion: 1, cost: 0.25 });
  const usageOnly = readTurn({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.5 },
  });
  assert.deepEqual(usageOnly.usage, { prompt: 3, completion: 1, cost: 0.5 });
  const none = readTurn({
    choices: [{ finish_reason: "stop", message: { content: "ок" } }],
    usage: { prompt_tokens: 3, completion_tokens: 1 },
  });
  assert.deepEqual(none.usage, { prompt: 3, completion: 1, cost: null });
});

test("ошибка внутри потока не прячется", () => {
  assert.throws(() => readTurnText('data: {"error":{"message":"слот занят"}}\n'), /слот занят/);
  assert.throws(() => readTurnText("не поток"), /в ответе нет сообщения/);
});

test("finish_reason length остаётся как прислал провайдер", () => {
  const turn = readTurn({
    choices: [{ finish_reason: "length", message: { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "write_note", arguments: "{" } }] } }],
  });
  assert.equal(turn.finishReason, "length");
  assert.equal(readTurn({ choices: [{ message: { content: "ок" } }] }).finishReason, null);
});

function sseLine(event: unknown): string {
  return "data: " + JSON.stringify(event);
}

const SSE_SAMPLE = [
  ": ping",
  "event: message",
  sseLine({ choices: [{ finish_reason: null, delta: { content: "При" } }], usage: { prompt_tokens: 7 } }),
  sseLine({ choices: [{ finish_reason: null, delta: { content: "вет, " } }], usage: { prompt_tokens: 0 } }),
  sseLine({
    choices: [{
      finish_reason: null,
      delta: {
        tool_calls: [
          { index: 1, id: "b", function: { name: "append_note", arguments: "{\"text\":" } },
          { index: 0, id: "a", function: { name: "read_note", arguments: "{\"path\":" } },
        ],
      },
    }],
  }),
  sseLine({
    choices: [{
      finish_reason: "tool_calls",
      delta: {
        tool_calls: [
          { index: 0, function: { arguments: "\"a.md\"}" } },
          { index: 1, function: { arguments: "\"привет\"}" } },
        ],
      },
    }],
    usage: { completion_tokens: 5 },
  }),
  sseLine({ choices: [{ finish_reason: "stop", delta: {} }], usage: { completion_tokens: 9 } }),
  "data: [DONE]",
  sseLine({ choices: [{ finish_reason: null, delta: { content: "после DONE" } }] }),
].join("\n");

test("TurnReader на полном потоке даёт тот же ответ, что readTurnText", () => {
  const expected = readTurnText(SSE_SAMPLE);
  const reader = new TurnReader();
  reader.feed(SSE_SAMPLE);
  assert.deepEqual(reader.finish(), expected);
  assert.equal(expected.content, "Привет, ");
  assert.equal(expected.finishReason, "stop");
  assert.deepEqual(expected.usage, { prompt: 7, completion: 9, cost: null });
  assert.deepEqual(expected.tool_calls?.map((call) => call.function.name), ["read_note", "append_note"]);
  assert.equal(expected.tool_calls?.[0].function.arguments, '{"path":"a.md"}');
  assert.equal(expected.tool_calls?.[1].function.arguments, '{"text":"привет"}');
});

test("TurnReader не теряет символы при разбиении потока на любой позиции", () => {
  const expected = readTurnText(SSE_SAMPLE);
  for (let i = 0; i <= SSE_SAMPLE.length; i++) {
    const deltas: string[] = [];
    const reader = new TurnReader((text) => deltas.push(text));
    reader.feed(SSE_SAMPLE.slice(0, i));
    reader.feed(SSE_SAMPLE.slice(i));
    assert.deepEqual(reader.finish(), expected, "разбиение на позиции " + i);
    assert.equal(deltas.join(""), expected.content);
  }
});

test("onDelta вызывается только для непустого content и по порядку", () => {
  const deltas: string[] = [];
  const reader = new TurnReader((text) => deltas.push(text));
  reader.feed([
    sseLine({ choices: [{ delta: { content: "", reasoning_content: "думаю" } }] }),
    sseLine({ choices: [{ delta: { content: "раз" } }] }),
    sseLine({ choices: [{ delta: {} }] }),
    sseLine({ choices: [{ delta: { content: "два" } }] }),
    "data: [DONE]",
  ].join("\n"));
  reader.finish();
  assert.deepEqual(deltas, ["раз", "два"]);
});

test("[DONE] прекращает обработку событий после него", () => {
  const reader = new TurnReader();
  reader.feed('data: {"choices":[{"delta":{"content":"ок"}}]}\ndata: [DONE]\n');
  reader.feed('data: {"choices":[{"delta":{"content":"поздний"}}]}\n');
  const turn = reader.finish();
  assert.equal(turn.content, "ок");
});

test("ошибки TurnReader совпадают с ошибками readTurnText", () => {
  const emptyBody = () => {
    const reader = new TurnReader();
    reader.feed("");
    reader.finish();
  };
  assert.throws(emptyBody, /в ответе нет сообщения/);
  assert.throws(() => readTurnText(""), /в ответе нет сообщения/);
  assert.throws(() => {
    const reader = new TurnReader();
    reader.feed("data:\n");
    reader.finish();
  }, /в ответе нет сообщения/);
  assert.throws(() => {
    const reader = new TurnReader();
    reader.feed("data: {битый}\n");
    reader.finish();
  }, /в ответе нет сообщения/);
  assert.throws(() => {
    const reader = new TurnReader();
    reader.feed('data: {"usage":{"prompt_tokens":1}}\n');
    reader.finish();
  }, /в ответе нет сообщения/);
  assert.throws(() => {
    const reader = new TurnReader();
    reader.feed('data: {"error":{"message":"слот занят"}}\n');
    reader.finish();
  }, /слот занят/);
});

test("feed после finish — ошибка", () => {
  const reader = new TurnReader();
  reader.feed('data: {"choices":[{"delta":{"content":"ок"}}]}\n');
  assert.equal(reader.finish().content, "ок");
  assert.throws(() => reader.feed("data: ещё\n"), /поток уже завершён/);
});

test("TurnReader понимает CRLF, в том числе разрыв между \\r и \\n", () => {
  const expected = readTurnText(SSE_SAMPLE);
  const crlf = SSE_SAMPLE.replace(/\n/g, "\r\n");
  assert.deepEqual(readTurnText(crlf), expected);
  const reader = new TurnReader();
  const at = crlf.indexOf("\r\n") + 1; // первый кусок кончается \\r, второй начинается с \\n
  reader.feed(crlf.slice(0, at));
  reader.feed(crlf.slice(at));
  assert.deepEqual(reader.finish(), expected);
});

test("последняя data: строка без завершающего перевода разбирается в finish()", () => {
  const deltas: string[] = [];
  const reader = new TurnReader((text) => deltas.push(text));
  reader.feed('data: {"choices":[{"finish_reason":"stop","delta":{"content":"ок"}}]}');
  assert.deepEqual(deltas, [], "незавершённая строка остаётся в буфере");
  const turn = reader.finish();
  assert.deepEqual(deltas, ["ок"]);
  assert.equal(turn.content, "ок");
  assert.equal(turn.finishReason, "stop");
});

test("TurnReader сохраняет 4-байтовый UTF-8 (эмодзи) в content и дельтах", () => {
  const deltas: string[] = [];
  const reader = new TurnReader((text) => deltas.push(text));
  reader.feed('data: {"choices":[{"delta":{"content":"привет 🚗🚗"}}]}\ndata: [DONE]\n');
  const turn = reader.finish();
  assert.equal(turn.content, "привет 🚗🚗");
  assert.deepEqual(deltas, ["привет 🚗🚗"]);
});

test("runAgent передаёт onDelta в post, а частичный текст в историю не попадает", async () => {
  const deltas: string[] = [];
  const messages: { role: string; content: string }[] = [{ role: "user", content: "привет" }];
  await runAgent({
    messages,
    maxSteps: 2,
    onDelta: (text) => deltas.push(text),
    post: async (_history, onDelta) => {
      onDelta?.("при");
      onDelta?.("вет");
      return { content: "привет", finishReason: "stop", usage: null };
    },
    callTool: async () => ({ text: "нет" }),
  });
  assert.deepEqual(deltas, ["при", "вет"]);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[1], { role: "assistant", content: "привет" });
});

test("web-инструменты без сети отбиваются guard-ом", async () => {
  const { fs } = memoryFs();
  await assert.rejects(() => dispatchTool(fs, "web_search", { query: "тест" }), /поиск в сети выключен/);
  await assert.rejects(() => dispatchTool(fs, "fetch_url", { url: "https://example.com" }), /поиск в сети выключен/);
});

test("web_search ходит на адрес поиска и разбирает выдачу", async () => {
  const { fs } = memoryFs();
  const seen: string[] = [];
  const web = {
    async fetch(init: { url: string }) {
      seen.push(init.url + " " + init.method);
      return { status: 200, text: ISSUE_SEARCH_HTML, contentType: "text/html" };
    },
  };
  const out = await dispatchTool(fs, "web_search", { query: "тест" }, web);
  assert.deepEqual(seen, ["https://html.duckduckgo.com/html/?q=" + encodeURIComponent("тест") + " GET"]);
  assert.equal(out.text, "[1] Пример Ру\nhttps://example.com/wiki\nсниппет");
});

test("web_search отдаёт ошибку поиска, а не пустоту", async () => {
  const { fs } = memoryFs();
  const bad = {
    async fetch() {
      return { status: 403, text: "forbidden", contentType: "text/plain" };
    },
  };
  await assert.rejects(() => dispatchTool(fs, "web_search", { query: "тест" }, bad), /поиск ответил 403/);
  const blocked = {
    async fetch() {
      return { status: 200, text: EMPTY_BLOCKED_HTML, contentType: "text/html" };
    },
  };
  await assert.rejects(() => dispatchTool(fs, "web_search", { query: "тест" }, blocked), /заблокирован/);
  const чужая = {
    async fetch() {
      return { status: 200, text: ANOMALY_HTML, contentType: "text/html" };
    },
  };
  await assert.rejects(() => dispatchTool(fs, "web_search", { query: "тест" }, чужая), /разметка выдачи не распознана/);
});

test("маркер блокировки в сниппете легитимного запроса не ломает выдачу", async () => {
  const { fs } = memoryFs();
  const web = {
    async fetch() {
      return { status: 200, text: MARKER_SEARCH_HTML, contentType: "text/html" };
    },
  };
  const out = await dispatchTool(fs, "web_search", { query: "anomaly detection" }, web);
  assert.match(out.text, /\[1\] Детекция аномалий/);
  assert.match(out.text, /unusual traffic/);
});

test("fetch_url чистит страницу, бинарный тип не читает", async () => {
  const { fs } = memoryFs();
  const web = {
    async fetch(init: { url: string }) {
      if (init.url !== "https://example.com/page") throw new Error("не тот адрес");
      return { status: 200, text: "<html><head><style>p{}</style></head><body><h1>Заголовок</h1><p>Текст &amp; хвост</p></body></html>", contentType: "text/html; charset=utf-8" };
    },
  };
  const out = await dispatchTool(fs, "fetch_url", { url: "https://example.com/page" }, web);
  assert.equal(out.text, "Заголовок\nТекст & хвост");
  const binary = {
    async fetch() {
      return { status: 200, text: "%PDF-1.4", contentType: "application/pdf" };
    },
  };
  await assert.rejects(() => dispatchTool(fs, "fetch_url", { url: "https://example.com/doc.pdf" }, binary), /страница не текстовая \(Content-Type: application\/pdf\)/);
  const magicPdf = {
    async fetch() {
      return { status: 200, text: "%PDF-1.7\nбинарный мусор", contentType: "" };
    },
  };
  await assert.rejects(() => dispatchTool(fs, "fetch_url", { url: "https://example.com/doc.pdf" }, magicPdf), /страница не текстовая: в начале тела %PDF/);
  const magicZip = {
    async fetch() {
      return { status: 200, text: "PK\u0003\u0004архив", contentType: "" };
    },
  };
  await assert.rejects(() => dispatchTool(fs, "fetch_url", { url: "https://example.com/doc.zip" }, magicZip), /страница не текстовая: в начале тела PK/);
});

const ISSUE_SEARCH_HTML = [
  '<html><body><div class="result__body">',
  '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fwiki">Пример Ру</a>',
  '<a class="result__snippet" href="#">сниппет</a>',
  "</div></body></html>",
].join("\n");

const MARKER_SEARCH_HTML = [
  '<html><body><div class="result__body">',
  '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fanomaly">Детекция аномалий</a>',
  '<a class="result__snippet" href="#">Методы поиска unusual traffic в логах</a>',
  "</div></body></html>",
].join("\n");

const EMPTY_BLOCKED_HTML = '<html><body><div class="no-results">Unfortunately, bots use DuckDuckGo too: unusual traffic detected.</div></body></html>';

const ANOMALY_HTML = "<html><body>captcha required: unusual activity</body></html>";

test("неоднозначный путь не выбирает файл сам", async () => {
  const fs: VaultFs = {
    async find() {
      return null;
    },
    async findMany() {
      return ["a/заметка.md", "b/заметка.md"];
    },
    async files() {
      return [];
    },
    async read() {
      throw new Error("нельзя");
    },
    async write() {
      throw new Error("нельзя");
    },
    async writeBytes() {
      throw new Error("нельзя");
    },
    async bytes() {
      throw new Error("нельзя");
    },
    async children() {
      return [];
    },
    async mkdir() {
      throw new Error("нельзя");
    },
    async trash() {
      throw new Error("нельзя");
    },
  };
  await assert.rejects(() => resolvePath(fs, "заметка"), /несколько файлов/);
});

test("heic не отправляется модели", async () => {
  const fs: VaultFs = {
    async find(path) {
      return path === "кадр.heic" ? { path, folder: false } : null;
    },
    async findMany() {
      return [];
    },
    async files() {
      return [];
    },
    async read() {
      throw new Error("нельзя");
    },
    async write() {
      throw new Error("нельзя");
    },
    async writeBytes() {
      throw new Error("нельзя");
    },
    async bytes() {
      return Uint8Array.from([1]);
    },
    async children() {
      return [];
    },
    async mkdir() {
      throw new Error("нельзя");
    },
    async trash() {
      throw new Error("нельзя");
    },
  };
  await assert.rejects(() => dispatchTool(fs, "view_image", { path: "кадр.heic" }), /png, jpeg, gif и webp/);
});

test("create_folder создаёт недостающих родителей и не затирает файл", async () => {
  const folders = new Set<string>();
  const files = new Set<string>(["заметка.md"]);
  const trashed: string[] = [];
  const fs: VaultFs = {
    async find(path) {
      if (folders.has(path)) return { path, folder: true };
      if (files.has(path)) return { path, folder: false };
      return null;
    },
    async findMany() {
      return [];
    },
    async files() {
      return [];
    },
    async read() {
      throw new Error("нельзя");
    },
    async write() {
      throw new Error("нельзя");
    },
    async writeBytes() {
      throw new Error("нельзя");
    },
    async bytes() {
      throw new Error("нельзя");
    },
    async children() {
      return [];
    },
    async mkdir(path) {
      const slash = path.lastIndexOf("/");
      if (slash > 0 && !folders.has(path.slice(0, slash))) throw new Error("нет папки " + path.slice(0, slash));
      if (folders.has(path)) throw new Error("папка уже есть");
      if (files.has(path)) throw new Error("это файл: " + path);
      folders.add(path);
    },
    async trash(path) {
      if (!files.has(path)) throw new Error("нет");
      files.delete(path);
      trashed.push(path);
    },
  };
  const made = await dispatchTool(fs, "create_folder", { path: "/архив/2026/" });
  assert.equal(made.text, "создал папки архив, архив/2026");
  assert.deepEqual([...folders], ["архив", "архив/2026"]);
  const one = await dispatchTool(fs, "create_folder", { path: "архив/2026/май" });
  assert.equal(one.text, "создал папку архив/2026/май");
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: "архив/2026" }), /папка уже есть/);
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: "заметка.md" }), /это файл: заметка.md/);
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: "заметка.md/внутри" }), /это файл: заметка.md/);
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: ".obsidian/plugins" }), /такой путь создать нельзя/);
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: "архив/../секрет" }), /такой путь создать нельзя/);
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: "архив//черновик" }), /такой путь создать нельзя/);
  await assert.rejects(() => dispatchTool(fs, "create_folder", { path: "" }), /такой путь создать нельзя/);
});

test("delete_note отправляет файл в корзину, а не стирает", async () => {
  const { fs, files, trashed } = memoryFs();
  const out = await dispatchTool(fs, "delete_note", { path: "лекция" });
  assert.equal(out.text, "отправил в корзину лекция.md");
  assert.deepEqual(trashed, ["лекция.md"]);
  assert.ok(!files.has("лекция.md"));
});

test("delete_note не трогает .obsidian и папки", async () => {
  const { fs } = memoryFs();
  await assert.rejects(() => dispatchTool(fs, "delete_note", { path: ".obsidian/app.json" }), /папку \.obsidian не трогаю/);
  await assert.rejects(() => dispatchTool(fs, "delete_note", { path: "нет такой.md" }), /нет файла/);
});

test("append_note дописывает в конец и под заголовок, чужой файл не создаёт", async () => {
  const { fs, files } = memoryFs();
  const end = await dispatchTool(fs, "append_note", { path: "лекция", content: "Ещё." });
  assert.equal(end.text, "дописал в лекция.md");
  assert.equal(files.get("лекция.md"), "Было так.\n\nЕщё.\n");
  files.set("лекция.md", "# День\n\nутро\n");
  const under = await dispatchTool(fs, "append_note", { path: "лекция.md", content: "вечер", heading: "День" });
  assert.equal(under.text, "дописал в лекция.md");
  assert.equal(files.get("лекция.md"), "# День\n\nутро\n\nвечер\n");
  await assert.rejects(() => dispatchTool(fs, "append_note", { path: "нет.md", content: "x" }), /нет файла/);
  await assert.rejects(() => dispatchTool(fs, "append_note", { path: "лекция.md", content: "x", heading: "Ночь" }), /нет заголовка Ночь/);
  assert.equal(files.get("лекция.md"), "# День\n\nутро\n\nвечер\n");
});

test("save_attachment кладёт байты вложения и вставляет ссылку", async () => {
  const { fs, files, images } = memoryFs();
  const shot = Uint8Array.from([9, 8, 7]);
  const attachments: Attachment[] = [{ kind: "image", name: "снимок.png", mime: "image/png", base64: bytesToBase64(shot) }];
  const saved = await dispatchTool(fs, "save_attachment", { name: "снимок.png", path: "снимок.png", note: "лекция" }, undefined, attachments);
  assert.equal(saved.text, "сохранил снимок.png и вставил в лекция.md");
  assert.deepEqual(images.get("снимок.png"), shot);
  assert.equal(files.get("лекция.md"), "Было так.\n\n![[снимок.png]]\n");
  await assert.rejects(() => dispatchTool(fs, "save_attachment", { name: "нет.png", path: "a.png" }, undefined, attachments), /нет вложения нет.png/);
  await assert.rejects(() => dispatchTool(fs, "save_attachment", { name: "снимок.png", path: "снимок.png" }, undefined, attachments), /файл уже есть/);
  await assert.rejects(() => dispatchTool(fs, "save_attachment", { name: "снимок.png", path: "папка/снимок.png" }, undefined, attachments), /нет папки папка/);
  await assert.rejects(() => dispatchTool(fs, "save_attachment", { name: "снимок.png", path: ".obsidian/a.png" }, undefined, attachments), /такой путь записать нельзя/);
  await assert.rejects(
    () => dispatchTool(fs, "save_attachment", { name: "снимок.png", path: "другой.png", heading: "День" }, undefined, attachments),
    /heading указан без заметки/,
  );
  const only = await dispatchTool(fs, "save_attachment", { name: "снимок.png", path: "только.png" }, undefined, attachments);
  assert.equal(only.text, "сохранил только.png");
  assert.equal(files.get("лекция.md"), "Было так.\n\n![[снимок.png]]\n");
});

test("save_attachment сохраняет текстовое вложение как utf-8 байты", async () => {
  const { fs, images } = memoryFs();
  const attachments: Attachment[] = [{ kind: "text", name: "заметка.md", text: "# заголовок" }];
  const saved = await dispatchTool(fs, "save_attachment", { name: "заметка.md", path: "заметка.md" }, undefined, attachments);
  assert.equal(saved.text, "сохранил заметка.md");
  assert.equal(new TextDecoder().decode(images.get("заметка.md")), "# заголовок");
});

test("search_vault ищет по заметкам и пропускает скрытое и бинарное", async () => {
  const fs = searchFs(new Map([
    ["b.md", "первая строка\nбез совпадений\n"],
    ["a.md", "Искомая строка здесь\n"],
    ["c/глубокий.txt", "Ещё одна искомая строка\n"],
    [".obsidian/настройка.md", "искомая строка в настройках\n"],
    ["кадр.png", "искомая строка\n"],
  ]));
  const out = await dispatchTool(fs, "search_vault", { query: "Искомая" });
  assert.equal(out.text, "a.md:1: Искомая строка здесь\nc/глубокий.txt:1: Ещё одна искомая строка");
});

test("search_vault ограничивает поиск папкой", async () => {
  const fs = searchFs(new Map([
    ["папка/a.md", "искомое в папке\n"],
    ["папка2/b.md", "искомое в папке2\n"],
    ["c.md", "искомое в корне\n"],
  ]));
  const out = await dispatchTool(fs, "search_vault", { query: "искомое", path: "папка" });
  assert.equal(out.text, "папка/a.md:1: искомое в папке");
});

test("search_vault переживает нечитаемый файл и сообщает о нём", async () => {
  const fs = searchFs(new Map([
    ["a.md", "искомое в a\n"],
    ["b.md", "искомое в b\n"],
    ["c.md", "искомое в c\n"],
  ]), new Set(["b.md"]));
  const out = await dispatchTool(fs, "search_vault", { query: "искомое" });
  assert.equal(out.text, "a.md:1: искомое в a\nc.md:1: искомое в c\n(не читался 1 файлов)");
});

test("search_vault падает, если не прочитался ни один файл-кандидат", async () => {
  const fs = searchFs(new Map([
    ["a.md", "искомое в a\n"],
    ["b.md", "искомое в b\n"],
  ]), new Set(["a.md", "b.md"]));
  await assert.rejects(() => dispatchTool(fs, "search_vault", { query: "искомое" }), /search_vault: не прочитал ни один из 2 файлов/);
});

test("search_vault на пустом хранилище и без совпадений отвечает «ничего не найдено»", async () => {
  const empty = searchFs(new Map());
  assert.equal((await dispatchTool(empty, "search_vault", { query: "что-то" })).text, "ничего не найдено: что-то");
  const noHits = searchFs(new Map([["a.md", "другой текст\n"]]));
  assert.equal((await dispatchTool(noHits, "search_vault", { query: "что-то" })).text, "ничего не найдено: что-то");
});

test("search_vault режет выдачу лимитом совпадений", async () => {
  const many = Array.from({ length: 60 }, (_, index) => "искомая строка " + index).join("\n");
  const fs = searchFs(new Map([["a.md", many]]));
  const out = await dispatchTool(fs, "search_vault", { query: "искомая" });
  const lines = out.text.split("\n");
  assert.equal(lines.length, SEARCH_MATCH_LIMIT + 1);
  assert.equal(lines[lines.length - 1], "(обрезано: показаны " + SEARCH_MATCH_LIMIT + " совпадений)");
  assert.equal(lines[0], "a.md:1: искомая строка 0");
  assert.equal(lines[SEARCH_MATCH_LIMIT - 1], "a.md:" + SEARCH_MATCH_LIMIT + ": искомая строка " + (SEARCH_MATCH_LIMIT - 1));
});

test("search_vault не помечает обрезку, когда совпадений ровно по лимиту", async () => {
  const fs = searchFs(new Map([
    ["a.md", Array.from({ length: 30 }, (_, index) => "искомая " + index).join("\n")],
    ["b.md", Array.from({ length: 20 }, (_, index) => "искомая " + index).join("\n")],
  ]));
  const out = await dispatchTool(fs, "search_vault", { query: "искомая" });
  assert.equal(out.text.split("\n").length, SEARCH_MATCH_LIMIT);
  assert.ok(!out.text.includes("обрезано"));
});

test("search_vault помечает лимит, пока остались непросмотренные файлы", async () => {
  // Ограниченная работа: после достижения лимита остальные файлы не читаются,
  // поэтому пометка ставится, даже если в них совпадений нет (SPEC §7).
  const fs = searchFs(new Map([
    ["a.md", Array.from({ length: SEARCH_MATCH_LIMIT }, (_, index) => "искомая " + index).join("\n")],
    ["z.md", "без совпадений\n"],
  ]));
  const out = await dispatchTool(fs, "search_vault", { query: "искомая" });
  assert.ok(out.text.endsWith("(обрезано: показаны " + SEARCH_MATCH_LIMIT + " совпадений)"));
});

test("search_vault проверяет аргументы", async () => {
  const fs = searchFs(new Map());
  await assert.rejects(() => dispatchTool(fs, "search_vault", {}), /search_vault: query должен быть строкой/);
  await assert.rejects(() => dispatchTool(fs, "search_vault", { query: "  " }), /search_vault: пустой запрос/);
  await assert.rejects(() => dispatchTool(fs, "search_vault", { query: "x", path: ".obsidian" }), /папку \.obsidian не читаю/);
});

test("read_note читает диапазон строк и не смешивает его с offset", async () => {
  const { fs, files } = memoryFs();
  files.set("лекция.md", "первая\nвторая\nтретья\nчетвёртая\nпятая");
  const both = await dispatchTool(fs, "read_note", { path: "лекция.md", startLine: 2, endLine: 3 });
  assert.equal(both.text, "строки 2-3 из 5\nвторая\nтретья");
  const from = await dispatchTool(fs, "read_note", { path: "лекция.md", startLine: 4 });
  assert.equal(from.text, "строки 4-5 из 5\nчетвёртая\nпятая");
  const to = await dispatchTool(fs, "read_note", { path: "лекция.md", endLine: 2 });
  assert.equal(to.text, "строки 1-2 из 5\nпервая\nвторая");
  const over = await dispatchTool(fs, "read_note", { path: "лекция.md", endLine: 99 });
  assert.equal(over.text, "строки 1-5 из 5\nпервая\nвторая\nтретья\nчетвёртая\nпятая");
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "лекция.md", startLine: 1, endLine: 2, offset: 0 }), /offset и startLine вместе не указываются/);
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "лекция.md", startLine: 0 }), /startLine должен быть целым числом от 1/);
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "лекция.md", startLine: "2" }), /startLine должен быть целым числом от 1/);
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "лекция.md", startLine: 6 }), /строка 6 за концом заметки \(5 строк\)/);
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "лекция.md", startLine: 3, endLine: 2 }), /endLine меньше startLine/);
  const old = await dispatchTool(fs, "read_note", { path: "лекция.md", offset: 0 });
  assert.equal(old.text, "первая\nвторая\nтретья\nчетвёртая\nпятая");
});

test("read_note проверяет аргументы до чтения файла", async () => {
  const { fs } = memoryFs();
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "нет-такой.md", startLine: 0 }), /startLine должен быть целым числом от 1/);
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "нет-такой.md", startLine: 1, endLine: 2, offset: 0 }), /offset и startLine вместе не указываются/);
  await assert.rejects(() => dispatchTool(fs, "read_note", { path: "нет-такой.md", offset: -1 }), /offset должен быть целым числом от 0/);
});
