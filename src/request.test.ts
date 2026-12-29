import assert from "node:assert/strict";
import test from "node:test";
import { HttpTimeoutError, type HttpInit } from "./http.ts";
import { chatRequestBody, ModelHttpError, requestSteps, sendModelRequest, type ModelRequestContext } from "./request.ts";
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
  opts: {
    timeout?: number;
    streamFetchDisabled?: boolean;
    onDelta?: (text: string) => void;
    /** Поведение ожидания повтора сверх записи: например, навечно висящий sleep. */
    sleep?: (ms: number) => Promise<void>;
    /** Часы для `Retry-After` в формате HTTP-date. */
    now?: () => number;
  } = {},
) {
  const apiCalls: HttpInit[] = [];
  // Ожидание повтора по умолчанию инъективное: тесты не ждут реально,
  // но видят, сколько просил backoff/Retry-After.
  const sleeps: number[] = [];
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
    sleep: async (ms) => {
      sleeps.push(ms);
      if (opts.sleep) await opts.sleep(ms);
    },
    now: opts.now ?? Date.now,
    onController: (controller) => {
      state.controllers.push(controller);
      state.active = controller;
    },
    onControllerDone: (controller) => {
      if (state.active === controller) state.active = null;
    },
  };
  return { ctx, state, apiCalls, sleeps };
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
  assert.equal(fetch.calls.length, 1);
  assert.equal(apiCalls.length, 0);
  assert.equal(state.fetchDisabled, false);
});

test("403 — один вызов, ни каскад, ни ретраи его не повторяют", async () => {
  const fetch = abortableFetch(() => new Response("no", { status: 403 }));
  const { ctx, apiCalls, sleeps } = setup(fetch.impl);
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof ModelHttpError && err.status === 403,
  );
  assert.equal(fetch.calls.length, 1);
  assert.equal(apiCalls.length, 0);
  assert.equal(sleeps.length, 0);
});

test("сетевой сбой на шаге 1 отключает fetch для всех шагов каскада", async () => {
  // Регрессия: признак отключения жил в снимке ctx, и после fallback-400
  // шаг 2 снова пробовал fetch вместо callApi.
  const fetch = abortableFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  const { ctx, apiCalls } = setup(fetch.impl);
  const statuses = [400, 200];
  ctx.callApi = async (init) => {
    apiCalls.push(init);
    const status = statuses[apiCalls.length - 1];
    return status === 200 ? { status: 200, text: FALLBACK_JSON } : { status, text: "err" };
  };
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "fallback");
  assert.equal(fetch.calls.length, 1);
  assert.equal(apiCalls.length, 2);
});

test("«стоп» во время каскада не даёт дослать следующие шаги", async () => {
  let stopped = false;
  const { ctx, apiCalls } = setup(undefined, { streamFetchDisabled: true });
  ctx.isStopped = () => stopped;
  ctx.callApi = async (init) => {
    apiCalls.push(init);
    stopped = true; // «стоп» пришло, пока висел шаг 1
    return { status: 400, text: "err" };
  };
  await assert.rejects(() => sendModelRequest(ctx), /остановлено/);
  assert.equal(apiCalls.length, 1);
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

test("сбой чтения тела HTTP-ошибки (не отмена) — статус без тела, 502 повторяется", async () => {
  // Свежий сломанный поток на каждую попытку: ответ-стрим одноразовый.
  const broken = () =>
    new ReadableStream<Uint8Array>({
      pull() {
        throw new TypeError("socket hang up");
      },
    });
  const fetch = abortableFetch(() => new Response(broken(), { status: 502 }));
  const { ctx, apiCalls, sleeps } = setup(fetch.impl);
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof ModelHttpError && err.message === "модель ответила 502",
  );
  assert.equal(apiCalls.length, 0);
  // 502 транзиентный: три попытки на шаг, статус без тела сохраняется.
  assert.equal(fetch.calls.length, 3);
  assert.equal(sleeps.length, 2);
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

// --- построитель тела запроса (план 05) ---

const MESSAGES = [{ role: "user" as const, content: "привет" }];

test("chatRequestBody: провайдер без параметров — базовое тело в фиксированном порядке", () => {
  const body = chatRequestBody(PROVIDER, "m", MESSAGES, [{ type: "function" }]);
  assert.deepEqual(Object.keys(body), ["model", "messages", "tools", "stream", "stream_options"]);
  assert.equal(body.model, "m");
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.ok(!("temperature" in body) && !("max_tokens" in body) && !("reasoning_effort" in body));
});

test("chatRequestBody: параметры генерации, ноль температуры не отбрасывается", () => {
  const provider: Provider = { ...PROVIDER, temperature: 0, maxTokens: 4096, reasoningEffort: "high" };
  const body = chatRequestBody(provider, "m", MESSAGES, undefined);
  assert.deepEqual(Object.keys(body), ["model", "messages", "temperature", "max_tokens", "reasoning_effort", "stream", "stream_options"]);
  assert.equal(body.temperature, 0);
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.reasoning_effort, "high");
});

test("chatRequestBody: stream false и includeUsage false", () => {
  const noStream = chatRequestBody(PROVIDER, "m", MESSAGES, undefined, { stream: false });
  assert.equal(noStream.stream, false);
  assert.ok(!("stream_options" in noStream));

  const noUsage = chatRequestBody(PROVIDER, "m", MESSAGES, undefined, { includeUsage: false });
  assert.equal(noUsage.stream, true);
  assert.ok(!("stream_options" in noUsage));
});

test("chatRequestBody: пустой tools не отправляется", () => {
  assert.ok(!("tools" in chatRequestBody(PROVIDER, "m", MESSAGES, [])));
  assert.ok(!("tools" in chatRequestBody(PROVIDER, "m", MESSAGES, undefined)));
  assert.ok(!("tools" in chatRequestBody(PROVIDER, "m", MESSAGES, [{ type: "function" }], { includeTools: false })));
  const tools = [{ type: "function" }];
  assert.equal(chatRequestBody(PROVIDER, "m", MESSAGES, tools).tools, tools);
});

test("chatRequestBody: входные provider и messages не мутируются", () => {
  const provider: Provider = { ...PROVIDER };
  const messages = [{ role: "user" as const, content: "привет" }];
  const before = JSON.stringify({ provider, messages });
  chatRequestBody(provider, "m", messages, [{ type: "function" }], { stream: false });
  assert.equal(JSON.stringify({ provider, messages }), before);
});

test("requestSteps: ровно три шага, последний без стрима", () => {
  assert.deepEqual(requestSteps(), [
    { stream: true, includeUsage: true },
    { stream: true, includeUsage: false },
    { stream: false },
  ]);
});

// --- каскад 400/422 (план 05) ---

/** Тело запроса из записанного вызова fetch. */
function stepBody(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body));
}

test("каскад: 2xx на первом шаге — один вызов", async () => {
  const fetch = abortableFetch(() => sseResponse(SSE_OK));
  const { ctx, apiCalls } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.equal(fetch.calls.length, 1);
  assert.equal(apiCalls.length, 0);
});

test("каскад: 400 на первом шаге, 200 на втором — повтор без stream_options", async () => {
  const fetch = abortableFetch((init) => {
    if ("stream_options" in stepBody(init)) return new Response("nope", { status: 400 });
    return sseResponse(SSE_OK);
  });
  const { ctx, apiCalls } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.equal(fetch.calls.length, 2);
  assert.equal(apiCalls.length, 0);
  const second = stepBody(fetch.calls[1]);
  assert.equal(second.stream, true);
  assert.ok(!("stream_options" in second));
});

test("каскад: 400 и 422 — третий шаг stream false", async () => {
  const statuses = [400, 422];
  const fetch = abortableFetch(() => {
    const status = statuses.shift();
    if (status !== undefined) return new Response("err", { status });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ок" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const { ctx, apiCalls } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "ок");
  assert.equal(fetch.calls.length, 3);
  assert.equal(apiCalls.length, 0);
  const third = stepBody(fetch.calls[2]);
  assert.equal(third.stream, false);
  assert.ok(!("stream_options" in third));
});

test("каскад: 401 — один вызов, ошибка сразу", async () => {
  const fetch = abortableFetch(() => new Response("bad key", { status: 401 }));
  const { ctx, apiCalls } = setup(fetch.impl);
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof ModelHttpError && err.status === 401 && err.message === "модель ответила 401: bad key",
  );
  assert.equal(fetch.calls.length, 1);
  assert.equal(apiCalls.length, 0);
});

test("каскад: все три шага 400 — ошибка последнего ответа, три вызова", async () => {
  let n = 0;
  const fetch = abortableFetch(() => new Response("шаг " + ++n, { status: 400 }));
  const { ctx } = setup(fetch.impl);
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof ModelHttpError && err.status === 400 && err.message === "модель ответила 400: шаг 3",
  );
  assert.equal(fetch.calls.length, 3);
});

test("каскад без fetch: 400, 422, 200 через callApi — три вызова", async () => {
  const { ctx, apiCalls } = setup(undefined);
  const statuses = [400, 422, 200];
  ctx.callApi = async (init) => {
    apiCalls.push(init);
    const status = statuses[apiCalls.length - 1];
    return status === 200 ? { status: 200, text: FALLBACK_JSON } : { status, text: "err" };
  };
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "fallback");
  assert.equal(apiCalls.length, 3);
  const first = JSON.parse(String(apiCalls[0].body));
  const second = JSON.parse(String(apiCalls[1].body));
  const third = JSON.parse(String(apiCalls[2].body));
  assert.equal(first.stream, true);
  assert.deepEqual(first.stream_options, { include_usage: true });
  assert.equal(second.stream, true);
  assert.ok(!("stream_options" in second));
  assert.equal(third.stream, false);
  assert.ok(!("stream_options" in third));
});

test("каскад: параметры генерации уходят в тело каждого шага", async () => {
  const fetch = abortableFetch((init) => {
    if ("stream_options" in stepBody(init)) return new Response("nope", { status: 400 });
    return sseResponse(SSE_OK);
  });
  const { ctx } = setup(fetch.impl);
  ctx.provider = { ...PROVIDER, temperature: 0, maxTokens: 4096, reasoningEffort: "low" };
  await sendModelRequest(ctx);
  assert.equal(fetch.calls.length, 2);
  for (const call of fetch.calls) {
    const body = stepBody(call);
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 4096);
    assert.equal(body.reasoning_effort, "low");
  }
});

// --- повторы транзиентных сбоев (релиз 0.1.67) ---

test("429 с Retry-After: ожидание равно заголовку, затем успех", async () => {
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    if (calls === 1) return new Response("wait", { status: 429, headers: { "retry-after": "3" } });
    return sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.deepEqual(sleeps, [3000]);
  assert.equal(fetch.calls.length, 2);
  assert.equal(String(fetch.calls[1].body), String(fetch.calls[0].body), "тело повтора идентичное");
});

test("429 с Retry-After как HTTP-date: ожидание от now до даты", async () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);
  const retryAt = new Date(now + 15_000).toUTCString();
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    if (calls === 1) return new Response("wait", { status: 429, headers: { "retry-after": retryAt } });
    return sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl, { now: () => now });
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.deepEqual(sleeps, [15000]);
});

test("Retry-After выше потолка ждётся как 60 с", async () => {
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    if (calls === 1) return new Response("wait", { status: 429, headers: { "retry-after": "120" } });
    return sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl);
  await sendModelRequest(ctx);
  assert.deepEqual(sleeps, [60000]);
});

test("429 без Retry-After: экспоненциальный backoff 1 с → 2 с с джиттером", async () => {
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    if (calls <= 2) return new Response("wait", { status: 429 });
    return sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.equal(sleeps.length, 2);
  const [first, second] = sleeps;
  assert.ok(first !== undefined && first >= 500 && first <= 1500, "первое ожидание — 1 с ±50%, а вышло " + first);
  assert.ok(second !== undefined && second >= 1000 && second <= 3000, "второе ожидание — 2 с ±50%, а вышло " + second);
});

test("битый Retry-After — как без заголовка: обычный backoff", async () => {
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    if (calls === 1) return new Response("wait", { status: 429, headers: { "retry-after": "soon" } });
    return sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl);
  await sendModelRequest(ctx);
  assert.equal(sleeps.length, 1);
  const first = sleeps[0];
  assert.ok(first !== undefined && first >= 500 && first <= 1500, "backoff вместо битого заголовка, а вышло " + first);
});

test("429 на всех попытках: ошибка последнего ответа с подсказкой, когда повторить", async () => {
  for (const item of [
    { header: undefined, hint: "4" }, // без заголовка — следующий интервал backoff: 1 с → 2 с → 4 с
    { header: "5", hint: "5" }, // заголовок важнее backoff
  ]) {
    const fetch = abortableFetch(
      () => new Response("wait", { status: 429, headers: item.header === undefined ? undefined : { "retry-after": item.header } }),
    );
    const { ctx, sleeps } = setup(fetch.impl);
    await assert.rejects(
      () => sendModelRequest(ctx),
      (err: unknown) =>
        err instanceof ModelHttpError &&
        err.status === 429 &&
        err.message === "модель ответила 429: wait, повтори через " + item.hint + " с",
    );
    assert.equal(fetch.calls.length, 3);
    assert.equal(sleeps.length, 2);
  }
});

test("503 — успех со второй попытки, тело идентичное", async () => {
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    if (calls === 1) return new Response("bad gateway", { status: 503 });
    return sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.equal(fetch.calls.length, 2);
  assert.equal(sleeps.length, 1);
  assert.equal(String(fetch.calls[1].body), String(fetch.calls[0].body));
});

test("500 и 401 — ноль повторов", async () => {
  for (const status of [500, 401]) {
    const fetch = abortableFetch(() => new Response("err", { status }));
    const { ctx, sleeps } = setup(fetch.impl);
    await assert.rejects(
      () => sendModelRequest(ctx),
      (err: unknown) => err instanceof ModelHttpError && err.status === status,
    );
    assert.equal(fetch.calls.length, 1);
    assert.equal(sleeps.length, 0);
  }
});

test("обрыв после начала SSE — ноль повторов: запрос мог тарифицироваться", async () => {
  let pulled = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled++ === 0) controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"нач"}}]}\n'));
      else throw new TypeError("network error");
    },
  });
  const fetch = abortableFetch(() => sseResponse(source));
  const { ctx, sleeps } = setup(fetch.impl);
  await assert.rejects(() => sendModelRequest(ctx), /соединение оборвалось/);
  assert.equal(fetch.calls.length, 1);
  assert.equal(sleeps.length, 0);
});

test("сетевой сбой fallback повторяется, затем успех", async () => {
  const { ctx, apiCalls, sleeps } = setup(undefined);
  let calls = 0;
  ctx.callApi = async (init) => {
    apiCalls.push(init);
    calls += 1;
    if (calls === 1) throw new Error("socket hang up");
    return { status: 200, text: FALLBACK_JSON };
  };
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "fallback");
  assert.equal(apiCalls.length, 2);
  assert.equal(sleeps.length, 1);
});

test("таймаут fallback (withDeadline) — ноль повторов", async () => {
  const { ctx, apiCalls, sleeps } = setup(undefined);
  ctx.callApi = async (init) => {
    apiCalls.push(init);
    throw new HttpTimeoutError("таймаут 5 с");
  };
  await assert.rejects(
    () => sendModelRequest(ctx),
    (err: unknown) => err instanceof HttpTimeoutError && err.message === "таймаут 5 с",
  );
  assert.equal(apiCalls.length, 1);
  assert.equal(sleeps.length, 0);
});

test("стоп во время ожидания backoff — «остановлено», новых попыток нет", async () => {
  let stopped = false;
  let calls = 0;
  const fetch = abortableFetch(() => {
    calls += 1;
    return new Response("wait", { status: 429, headers: { "retry-after": "30" } });
  });
  // Ожидание висит навечно: «стоп» должен оборвать его сам, по опросу признака.
  const { ctx, sleeps } = setup(fetch.impl, { sleep: () => new Promise<void>(() => undefined) });
  ctx.isStopped = () => stopped;
  const pending = sendModelRequest(ctx);
  await sleep(5);
  assert.equal(sleeps.length, 1, "ожидание повтора уже началось");
  stopped = true;
  await assert.rejects(pending, (err: unknown) => err instanceof Error && err.message === "остановлено");
  assert.equal(fetch.calls.length, 1);
});

test("ретраи не сдвигают шаг каскада, бюджет ретраев — на каждый шаг свой", async () => {
  let n = 0;
  const fetch = abortableFetch((init) => {
    n += 1;
    // Шаг 1: 503 (повтор того же шага), затем 400 (сдвиг каскада).
    // Шаг 2: 503 (повтор снова доступен — бюджет принадлежит шагу), затем 200.
    if ("stream_options" in stepBody(init)) {
      return n === 1 ? new Response("wait", { status: 503 }) : new Response("nope", { status: 400 });
    }
    return n === 3 ? new Response("wait", { status: 503 }) : sseResponse(SSE_OK);
  });
  const { ctx, sleeps } = setup(fetch.impl);
  const turn = await sendModelRequest(ctx);
  assert.equal(turn.content, "раз");
  assert.equal(fetch.calls.length, 4);
  assert.equal(sleeps.length, 2);
  // Попытки 1–2 принадлежат шагу 1 (одно тело), 3–4 — шагу 2 без stream_options.
  assert.ok("stream_options" in stepBody(fetch.calls[0]));
  assert.ok("stream_options" in stepBody(fetch.calls[1]));
  assert.ok(!("stream_options" in stepBody(fetch.calls[2])));
  assert.ok(!("stream_options" in stepBody(fetch.calls[3])));
  assert.equal(String(fetch.calls[0].body), String(fetch.calls[1].body));
  assert.equal(String(fetch.calls[2].body), String(fetch.calls[3].body));
});
