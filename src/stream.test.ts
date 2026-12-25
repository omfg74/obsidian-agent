import assert from "node:assert/strict";
import test from "node:test";
import { FetchBodyError, FetchNetworkError, isAbortError, readFetchTurn, streamFailure } from "./stream.ts";

const SSE_BODY = [
  'data: {"choices":[{"finish_reason":null,"delta":{"content":"Привет"}}]}',
  'data: {"choices":[{"finish_reason":null,"delta":{"content":", мир"}}]}',
  'data: {"choices":[{"finish_reason":"stop","delta":{}}],"usage":{"prompt_tokens":1,"completion_tokens":2}}',
  "data: [DONE]",
  "",
].join("\n");

const JSON_BODY = JSON.stringify({
  choices: [{ finish_reason: "stop", message: { content: "ок" } }],
  usage: { prompt_tokens: 2, completion_tokens: 1 },
});

/** Ответ с телом из заранее нарезанных кусков байтов. */
function chunkedResponse(pieces: Uint8Array[], contentType: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": contentType } });
}

/** Нарезка в несколько байт: рвёт и строки SSE, и многобайтовую кириллицу. */
function piecesOf(text: string, size: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const pieces: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) pieces.push(bytes.slice(i, i + size));
  return pieces;
}

test("readFetchTurn читает SSE по кускам и шлёт дельты", async () => {
  const deltas: string[] = [];
  let activity = 0;
  const pieces = piecesOf(SSE_BODY, 3);
  const res = chunkedResponse(pieces, "text/event-stream");
  const turn = await readFetchTurn(res, {
    onDelta: (text) => deltas.push(text),
    onActivity: () => activity++,
  });
  assert.equal(turn.content, "Привет, мир");
  assert.equal(turn.finishReason, "stop");
  assert.deepEqual(turn.usage, { prompt: 1, completion: 2, cost: null });
  assert.deepEqual(deltas, ["Привет", ", мир"]);
  assert.equal(activity, pieces.length, "onActivity зовётся на каждом чанке (сброс таймера простоя)");
});

test("readFetchTurn читает SSE за text/plain через подглядывание", async () => {
  const deltas: string[] = [];
  const res = chunkedResponse(piecesOf(SSE_BODY, 5), "text/plain; charset=utf-8");
  const turn = await readFetchTurn(res, { onDelta: (text) => deltas.push(text) });
  assert.equal(turn.content, "Привет, мир");
  assert.deepEqual(deltas, ["Привет", ", мир"]);
});

test("readFetchTurn читает application/json целиком, дельт нет", async () => {
  const deltas: string[] = [];
  const res = chunkedResponse(piecesOf(JSON_BODY, 4), "application/json");
  const turn = await readFetchTurn(res, { onDelta: (text) => deltas.push(text) });
  assert.equal(turn.content, "ок");
  assert.equal(turn.finishReason, "stop");
  assert.deepEqual(turn.usage, { prompt: 2, completion: 1, cost: null });
  assert.deepEqual(deltas, []);
});

test("readFetchTurn узнаёт JSON за text/plain и дельт не шлёт", async () => {
  const deltas: string[] = [];
  const res = chunkedResponse(piecesOf(JSON_BODY, 4), "text/plain");
  const turn = await readFetchTurn(res, { onDelta: (text) => deltas.push(text) });
  assert.equal(turn.content, "ок");
  assert.deepEqual(deltas, []);
});

test("пустое тело — ошибка «в ответе нет сообщения»", async () => {
  const res = new Response(null, { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(() => readFetchTurn(res), /в ответе нет сообщения/);
  const emptyStream = chunkedResponse([], "text/event-stream");
  await assert.rejects(() => readFetchTurn(emptyStream), /в ответе нет сообщения/);
});

test("ошибки чтения не заворачиваются, отмена уходит наверх", async () => {
  const abort = new Error("The user aborted a request.");
  abort.name = "AbortError";
  const body = new ReadableStream<Uint8Array>({
    pull() {
      throw abort;
    },
  });
  const res = new Response(body, { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(() => readFetchTurn(res), (err: unknown) => err === abort);
});

test("обрыв чтения тела (не отмена) заворачивается в FetchBodyError", async () => {
  const drop = new TypeError("network error");
  const body = new ReadableStream<Uint8Array>({
    pull() {
      throw drop;
    },
  });
  const res = new Response(body, { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(
    () => readFetchTurn(res),
    (err: unknown) => err instanceof FetchBodyError && err.message === "network error",
  );
  // Отмена по имени остаётся отменой, даже если это DOMException-подобный объект.
  const abortBody = new ReadableStream<Uint8Array>({
    pull() {
      throw { name: "AbortError" };
    },
  });
  const abortRes = new Response(abortBody, { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(() => readFetchTurn(abortRes), (err: unknown) => isAbortError(err));
});

test("readFetchTurn не теряет 4-байтовый UTF-8 (эмодзи), разорванный между чанками", async () => {
  const body = [
    'data: {"choices":[{"delta":{"content":"привет 🚗!"}}]}',
    'data: {"choices":[{"finish_reason":"stop","delta":{}}]}',
    "data: [DONE]",
    "",
  ].join("\n");
  // Кусок в 1 байт: каждый символ UTF-8 (кириллица и эмодзи) рвётся между чтениями.
  const res = chunkedResponse(piecesOf(body, 1), "text/event-stream");
  const deltas: string[] = [];
  const turn = await readFetchTurn(res, { onDelta: (text) => deltas.push(text) });
  assert.equal(turn.content, "привет 🚗!");
  assert.deepEqual(deltas, ["привет 🚗!"]);
});

test("readFetchTurn понимает CRLF и последнюю строку без завершающего перевода", async () => {
  const body = [
    'data: {"choices":[{"delta":{"content":"раз"}}]}',
    'data: {"choices":[{"delta":{"content":"два"}}]}',
    'data: {"choices":[{"finish_reason":"stop","delta":{}}]}',
    "data: [DONE]",
  ].join("\r\n"); // последняя строка без завершающего \r\n
  const res = chunkedResponse(piecesOf(body, 2), "text/event-stream");
  const turn = await readFetchTurn(res);
  assert.equal(turn.content, "раздва");
  assert.equal(turn.finishReason, "stop");
});

test("isAbortError узнаёт отмену по имени, а не по классу", () => {
  const abort = new Error("aborted");
  abort.name = "AbortError";
  assert.equal(isAbortError(abort), true);
  // Среда может вернуть ошибку отмены, не являющуюся экземпляром Error.
  assert.equal(isAbortError({ name: "AbortError" }), true);
  assert.equal(isAbortError(new TypeError("Failed to fetch")), false);
  assert.equal(isAbortError("AbortError"), false);
  assert.equal(isAbortError(null), false);
});

test("streamFailure отдаёт таймаут и стоп, остальное пробрасывается", () => {
  const plain = new Error("в ответе нет сообщения");
  const abort = new Error("aborted");
  abort.name = "AbortError";
  const base = { timedOut: false, timeoutText: "", aborted: false };
  assert.equal(streamFailure(plain, base), null);
  assert.equal(streamFailure(abort, base)?.message, "остановлено");
  assert.equal(streamFailure(plain, { ...base, aborted: true })?.message, "остановлено");
  assert.equal(streamFailure(plain, { ...base, timedOut: true, timeoutText: "таймаут 5 с" })?.message, "таймаут 5 с");
  // Таймаут приоритетнее стопа: сработал именно таймер простоя.
  assert.equal(streamFailure(abort, { timedOut: true, timeoutText: "таймаут 5 с", aborted: true })?.message, "таймаут 5 с");
});

test("FetchNetworkError — ошибка для класса «fallback разрешён»", () => {
  const err = new FetchNetworkError("Failed to fetch");
  assert.ok(err instanceof Error);
  assert.ok(err instanceof FetchNetworkError);
});