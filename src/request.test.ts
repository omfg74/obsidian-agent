import assert from "node:assert/strict";
import test from "node:test";
import type { HttpInit } from "./http.ts";
import { ModelHttpError, sendModelRequest, type ModelRequestContext } from "./request.ts";
import type { Provider } from "./settings.ts";

const enc = new TextEncoder();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const PROVIDER: Provider = {
  id: "p",
  name: "P",
  base: "https://api.test/v1",
  key: "k",
  model: "m",
};

const FALLBACK_JSON = JSON.stringify({
  choices: [{ finish_reason: "stop", message: { content: "fallback" } }],
});

const SSE_OK =
  'data: {"choices":[{"delta":{"content":"раз"}}]}\n' +
  'data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n' +
  "data: [DONE]\n\n";

function sseResponse(body: string | ReadableStream<Uint8Array>, status = 200): Response {
  return new Response(typeof body === "string" ? enc.encode(body) : body, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

/** Вешает на тело ответа отмену сигнала: как настоящий fetch, abort рвёт чтение. */
function watchAbort(res: Response, signal?: AbortSignal): Response {
  if (!res.body || !signal) return res;
  const reader = res.body.getReader();
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(signal.reason);
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
  aborted.catch(() => {});
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await Promise.race([reader.read(), aborted]);
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch (err) {
        controller.error(err);
      }
    },
  });
  return new Response(body, { status: res.status, headers: res.headers });
}

/** Фейковый fetch: запоминает вызовы и рвёт тело при отмене сигнала. */
function abortableFetch(handler: (init?: RequestInit) => Response | Promise<Response>) {
  const calls: RequestInit[] = [];
  const impl = async (_url: string, init?: RequestInit) => {
    calls.push(init ?? {});
    return watchAbort(await handler(init), init?.signal);
  };
  return { impl: impl as typeof fetch, calls };
}

function setup(
  fetchImpl: typeof fetch | undefined,
  opts: { timeout?: number; streamFetchDisabled?: boolean; onDelta?: (text: string) => void } = {},
) {
  const apiCalls: HttpInit[] = [];
  const state = {
    fetchDisabled: false,
    controllers: [] as AbortController[],
    active: null as AbortController | null,
  };
  const provider: Provider = opts.timeout === undefined ? PROVIDER : { ...PROVIDER, timeout: opts.timeout };
  const ctx: ModelRequestContext = {
    provider,
    model: "m",
    messages: [{ role: "user", content: "привет" }],
    tools: [],
    onDelta: opts.onDelta,
    fetchImpl,
    callApi: async (init) => {
      apiCalls.push(init);
      return { status: 200, text: FALLBACK_JSON };
    },
    streamFetchDisabled: opts.streamFetchDisabled ?? false,
    disableStreamFetch: () => {
      state.fetchDisabled = true;
    },
    onController: (controller) => {
      state.controllers.push(controller);
      state.active = controller;
    },
    onControllerDone: (controller) => {
      if (state.active === controller) state.active = null;
    },
  };
  return { ctx, state, apiCalls };
}

test("сетевой сбой fetch — один fallback через callApi, fetch отключается", async () => {
  const fetch = abortableFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  const { ctx, state, apiCalls } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "fallback");
  assert.equal(fetch.calls.length, 1);
  assert.equal(apiCalls.length, 1);
  assert.equal(state.fetchDisabled, true);
  assert.equal(state.active, null, "контроллер снят после запроса");
});

test("HTTP-ошибка — ModelHttpError, без fallback и без отключения fetch", async () => {
  const fetch = abortableFetch(() => new Response("boom", { status: 500 }));
  const { ctx, state, apiCalls } = setup(fetch.impl);
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof ModelHttpError && err.message === "модель ответила 500: boom",
  );
  assert.equal(apiCalls.length, 0);
  assert.equal(state.fetchDisabled, false);
});

test("ошибка провайдера в SSE не повторяет запрос", async () => {
  const fetch = abortableFetch(() => sseResponse('data: {"error":{"message":"квота исчерпана"}}\n\n'));
  const { ctx, apiCalls } = setup(fetch.impl);
  await assert.rejects(() => sendModelRequest(ctx), /квота исчерпана/);
  assert.equal(apiCalls.length, 0);
});

test("ошибка разбора SSE не повторяет запрос", async () => {
  const fetch = abortableFetch(() => sseResponse("data: {это не json}\n\n"));
  const { ctx, apiCalls } = setup(fetch.impl);
  await assert.rejects(() => sendModelRequest(ctx));
  assert.equal(apiCalls.length, 0);
});

test("обрыв тела: русская ошибка с просьбой повторить, без fallback, дельты до делёта доставлены", async () => {
  const deltas: string[] = [];
  let pulled = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled++ === 0) controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"нач"}}]}\n'));
      else throw new TypeError("network error");
    },
  });
  const fetch = abortableFetch(() => sseResponse(source));
  const { ctx, apiCalls, state } = setup(fetch.impl, { onDelta: (text) => deltas.push(text) });
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) =>
      err instanceof Error &&
      err.message === "соединение оборвалось при получении ответа (network error), повтори запрос",
  );
  assert.deepEqual(deltas, ["нач"]);
  assert.equal(apiCalls.length, 0);
  assert.equal(state.fetchDisabled, false);
});

test("чтение тела HTTP-ошибки: таймаут не проглатывается", async () => {
  const hanging = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
  const fetch = abortableFetch(() => sseResponse(hanging, 500));
  const { ctx, apiCalls } = setup(fetch.impl, { timeout: 0.02 });
  await assert.rejects(() => sendModelRequest(ctx), (err: unknown) => err instanceof Error && err.message === "таймаут 0.02 с");
  assert.equal(apiCalls.length, 0);
});

test("чтение тела HTTP-ошибки: стоп не проглатывается", async () => {
  const hanging = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
  const fetch = abortableFetch(() => sseResponse(hanging, 500));
  const { ctx, apiCalls, state } = setup(fetch.impl);
  const pending = sendModelRequest(ctx);
  await sleep(5);
  state.active?.abort();
  await assert.rejects(() => pending, (err: unknown) => err instanceof Error && err.message === "остановлено");
  assert.equal(apiCalls.length, 0);
});

test("сбой чтения тела HTTP-ошибки (не отмена) — статус без тела", async () => {
  const broken = new ReadableStream<Uint8Array>({
    pull() {
      throw new TypeError("socket hang up");
    },
  });
  const fetch = abortableFetch(() => new Response(broken, { status: 502 }));
  const { ctx, apiCalls } = setup(fetch.impl);
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof ModelHttpError && err.message === "модель ответила 502",
  );
  assert.equal(apiCalls.length, 0);
});

test("стоп во время потока: «остановлено», поздние дельты отбрасываются", async () => {
  const deltas: string[] = [];
  let push: ((text: string) => void) | null = null;
  let close: (() => void) | null = null;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (text) => controller.enqueue(enc.encode(text));
      close = () => controller.close();
    },
  });
  // Фейк не рвёт поток по abort: проверяем, что поздние дельты режет сам postFetch.
  const fetchImpl = (async () => sseResponse(source)) as typeof fetch;
  const { ctx, state, apiCalls } = setup(fetchImpl, { onDelta: (text) => deltas.push(text) });
  const pending = sendModelRequest(ctx);
  await sleep(5);
  push!('data: {"choices":[{"delta":{"content":"до"}}]}\n');
  await sleep(5);
  state.active?.abort();
  push!('data: {"choices":[{"delta":{"content":"после"}}]}\n');
  close!();
  await pending;
  assert.deepEqual(deltas, ["до"]);
  assert.equal(apiCalls.length, 0);
});

test("таймаут простоя сбрасывается на каждом чанке", async () => {
  let push: ((text: string) => void) | null = null;
  let close: (() => void) | null = null;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (text) => controller.enqueue(enc.encode(text));
      close = () => controller.close();
    },
  });
  const fetch = abortableFetch(() => sseResponse(source));
  const { ctx } = setup(fetch.impl, { timeout: 0.12 });
  const pending = sendModelRequest(ctx);
  await sleep(80);
  push!('data: {"choices":[{"delta":{"content":"раз"}}]}\n');
  await sleep(80);
  push!('data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n');
  push!("data: [DONE]\n\n");
  close!();
  // Без сброса на чанке таймер сработал бы на 120 мс, а ответ идёт 160 мс.
  const turn = await pending;
  assert.equal(turn.content, "раз");
});

test("таймер ограничивает ожидание заголовков и перезапускается после них", async () => {
  const fetch = abortableFetch(async () => {
    await sleep(80);
    let push: ((text: string) => void) | null = null;
    let close: (() => void) | null = null;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(enc.encode(text));
        close = () => controller.close();
      },
    });
    setTimeout(() => {
      push!('data: {"choices":[{"delta":{"content":"ок"}}]}\n');
      close!();
    }, 80);
    return sseResponse(source);
  });
  const { ctx } = setup(fetch.impl, { timeout: 0.12 });
  // Заголовки 80 мс + тело 80 мс = 160 мс > 120 мс: без перезапуска таймер
  // сработал бы во время чтения тела.
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "ок");
});

test("таймаут ожидания заголовков", async () => {
  const fetchImpl = ((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    })) as typeof fetch;
  const { ctx, state, apiCalls } = setup(fetchImpl, { timeout: 0.02 });
  await assert.rejects(() => sendModelRequest(ctx), (err: unknown) => err instanceof Error && err.message === "таймаут 0.02 с");
  assert.equal(apiCalls.length, 0);
  assert.equal(state.fetchDisabled, false, "таймаут не уходит в fallback");
});

test("streamFetchDisabled и отсутствие fetch идут сразу в callApi", async () => {
  const disabledFetch = abortableFetch(() => sseResponse(SSE_OK));
  const disabled = setup(disabledFetch.impl, { streamFetchDisabled: true });
  assert.equal((await sendModelRequest(disabled.ctx)).content, "fallback");
  assert.equal(disabledFetch.calls.length, 0);
  assert.equal(disabled.apiCalls.length, 1);

  const noFetch = setup(undefined);
  assert.equal((await sendModelRequest(noFetch.ctx)).content, "fallback");
  assert.equal(noFetch.apiCalls.length, 1);
});
