import { readTurnText, watchStop, type AssistantTurn, type ChatMessage, type visibleTools } from "./agent.ts";
import { HttpTimeoutError, type HttpInit } from "./http.ts";
import { chatCompletionsUrl, requestHeaders, type Provider } from "./settings.ts";
import { FetchBodyError, FetchNetworkError, isAbortError, readFetchTurn, streamFailure } from "./stream.ts";

/** Набор инструментов, уходящий в запрос (результат `visibleTools`). */
export type ToolSet = ReturnType<typeof visibleTools>;

/** HTTP-ответ провайдера не-2xx: сам по себе fallback не делает, право повтора решает статус. */
export class ModelHttpError extends Error {
  /** HTTP-статус ответа провайдера: 400/422 дают право на повтор шага каскада. */
  readonly status: number;
  /**
   * Ожидание из `Retry-After` в миллисекундах (с потолком) для 429/502/503/504;
   * null — заголовка нет или он неразбираемый. На fallback транспорте всегда
   * null: `callApi` заголовки ответа не возвращает.
   */
  readonly retryAfterMs: number | null;
  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Ответ `callApi` (requestUrl/CapacitorHttp): статус и уже целиком прочитанное тело. */
export type ApiResponse = { status: number; text: string };

export interface ChatRequestOptions {
  /** По умолчанию true. */
  stream?: boolean;
  /** По умолчанию true. */
  includeUsage?: boolean;
  /** По умолчанию true. */
  includeTools?: boolean;
}

/**
 * Тело запроса chat/completions: модель, сообщения и параметры генерации
 * провайдера (только заданные), инструменты (только непустые — некоторые
 * провайдеры отвергают `"tools": []`), стрим и usage. Ключи с `undefined`
 * не создаются: тесты на объект видят отсутствие поля, а не его значение.
 */
export function chatRequestBody(
  provider: Provider,
  model: string,
  messages: ChatMessage[],
  tools: unknown[] | undefined,
  options?: ChatRequestOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = { model, messages };
  if (provider.temperature !== undefined) body.temperature = provider.temperature;
  if (provider.maxTokens !== undefined) body.max_tokens = provider.maxTokens;
  if (provider.reasoningEffort !== undefined) body.reasoning_effort = provider.reasoningEffort;
  if (options?.includeTools !== false && Array.isArray(tools) && tools.length > 0) body.tools = tools;
  const stream = options?.stream !== false;
  body.stream = stream;
  if (stream && options?.includeUsage !== false) body.stream_options = { include_usage: true };
  return body;
}

/** Один шаг каскада совместимости: что менять в теле при повторе. */
export interface RequestStep {
  stream: boolean;
  includeUsage?: boolean;
}

/**
 * Каскад для серверов, не переваривающих стриминг: полный запрос, затем
 * без `stream_options`, затем обычный JSON-ответ. Максимум два повтора,
 * переход только на HTTP 400/422.
 */
export function requestSteps(): RequestStep[] {
  return [
    { stream: true, includeUsage: true },
    { stream: true, includeUsage: false },
    { stream: false },
  ];
}

/** Повторов сверх первого запроса на один шаг транспорта; каскад 400/422 — отдельно. */
const RETRY_LIMIT = 2;

/** Потолок ожидания перед повтором: дольше пользователь предпочтёт остановить сам. */
const RETRY_WAIT_MAX_MS = 60_000;

/** База экспоненциального backoff без `Retry-After`: 1 с → 2 с. */
const BACKOFF_BASE_MS = 1000;

/**
 * Транзиентные статусы, которые повторяем: лимит запросов и отказ шлюза/сервера.
 * 400/422 принадлежат каскаду и здесь не повторяются; 401/403/404 — тоже.
 */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);

/**
 * `Retry-After` в миллисекунды: секунды или HTTP-date (отсчёт от `now`),
 * потолок `RETRY_WAIT_MAX_MS`, прошедшая дата даёт 0; нет или битый — null.
 */
export function retryAfterMs(value: string | null, now: number): number | null {
  const text = value?.trim() ?? "";
  if (!text) return null;
  if (/^\d+$/.test(text)) return clampRetryWait(Number(text) * 1000);
  const date = Date.parse(text);
  if (Number.isNaN(date)) return null;
  return clampRetryWait(date - now);
}

function clampRetryWait(ms: number): number {
  return Math.min(Math.max(Math.round(ms), 0), RETRY_WAIT_MAX_MS);
}

/** Экспоненциальный backoff 1 с → 2 с с джиттером ±50%: синхронные клиенты не бьют по серверу одновременно. */
function backoffMs(retriesUsed: number): number {
  const base = Math.min(BACKOFF_BASE_MS * 2 ** retriesUsed, RETRY_WAIT_MAX_MS);
  return Math.round(base * (0.5 + Math.random()));
}

/** Сколько ждать перед этим повтором; null — ошибка не из списка повторов. */
function retryWaitMs(err: unknown, retriesUsed: number): number | null {
  if (err instanceof FetchNetworkError) return backoffMs(retriesUsed);
  if (err instanceof ModelHttpError && RETRY_STATUSES.has(err.status)) return err.retryAfterMs ?? backoffMs(retriesUsed);
  return null;
}

/** Ошибка после исчерпания бюджета: как с последней попытки, для 429 — с подсказкой, когда повторить. */
function exhaustedError(err: unknown, retriesUsed: number): unknown {
  if (!(err instanceof ModelHttpError) || err.status !== 429) return err;
  const waitMs = err.retryAfterMs ?? Math.min(BACKOFF_BASE_MS * 2 ** retriesUsed, RETRY_WAIT_MAX_MS);
  const seconds = Math.max(1, Math.ceil(waitMs / 1000));
  return new ModelHttpError(err.message + ", повтори через " + seconds + " с", err.status, err.retryAfterMs);
}

export interface ModelRequestContext {
  provider: Provider;
  model: string;
  messages: ChatMessage[];
  tools: ToolSet;
  onDelta?: (text: string) => void;
  /** `fetch` среды; undefined — значит fetch недоступен, сразу fallback. */
  fetchImpl?: typeof fetch;
  /** Прежний транспорт: `callApi` (requestUrl/CapacitorHttp). */
  callApi: (init: HttpInit) => Promise<ApiResponse>;
  /** fetch уже падал на сети/CORS на этом вопросе. */
  streamFetchDisabled: boolean;
  /** Запомнить, что fetch больше не пробуем до конца вопроса. */
  disableStreamFetch: () => void;
  /** Запрос остановлен («стоп»): последующие шаги каскада не отправляем, ожидание повтора прерываем. */
  isStopped?: () => boolean;
  /** Ожидание перед повтором; по умолчанию `setTimeout`. Инъекция для тестов, чтобы не ждать реально. */
  sleep?: (ms: number) => Promise<void>;
  /** Часы для `Retry-After` в формате HTTP-date; по умолчанию `Date.now`. */
  now?: () => number;
  /** Текущий запрос для кнопки «стоп». */
  onController: (controller: AbortController) => void;
  /** Запрос завершился: снять контроллер, если он всё ещё текущий. */
  onControllerDone: (controller: AbortController) => void;
}

/**
 * Запрос к модели с каскадом совместимости: шаги `requestSteps`, переход на
 * следующий только при HTTP 400/422. Внутри шага — повторы транзиентных
 * сбоев (429/502/503/504 и сетевой сбой fallback-транспорта), они шаг
 * каскада не сдвигают. Основной путь каждого шага — `fetch` со стримингом
 * и отменой, при недоступности `fetch` (сеть/CORS) — прежний
 * `requestUrl`/`CapacitorHttp`. Ошибка показывается с последнего шага.
 */
export async function sendModelRequest(ctx: ModelRequestContext): Promise<AssistantTurn> {
  let lastHttpError: ModelHttpError | null = null;
  // Сетевой сбой отключает fetch до конца этого запроса: признак живёт
  // локально, потому что ctx.streamFetchDisabled — снимок на момент создания
  // контекста, а disableStreamFetch пишет только в состояние плагина.
  const state = { fetchDisabled: ctx.streamFetchDisabled };
  for (const step of requestSteps()) {
    // «Стоп» во время запроса не даёт каскаду дослать остальные шаги.
    if (ctx.isStopped?.()) throw new Error("остановлено");
    try {
      return await sendStep(ctx, step, state);
    } catch (err) {
      // Каскад сдвигает только явный отказ сервера на тело запроса (400/422).
      // Транзиентные 429/502/503/504 и сетевой сбой fallback повторяются
      // внутри шага (`sendStep`); отмены, таймауты, обрыв тела после начала
      // ответа и разбор не повторяются нигде.
      if (err instanceof ModelHttpError && (err.status === 400 || err.status === 422)) {
        lastHttpError = err;
        continue;
      }
      throw err;
    }
  }
  // Сюда доходим только если все три шага вернули 400/422.
  throw lastHttpError ?? new Error("запрос к модели не выполнен");
}

/**
 * Один шаг каскада с повторами транзиентных сбоев: максимум `RETRY_LIMIT`
 * дополнительных попыток с идентичным телом. Повтор принадлежит этому шагу
 * и каскад не сдвигает; ожидание прерывается «стопом».
 */
async function sendStep(
  ctx: ModelRequestContext,
  step: RequestStep,
  state: { fetchDisabled: boolean },
): Promise<AssistantTurn> {
  let retriesUsed = 0;
  for (;;) {
    try {
      return await transportStep(ctx, step, state);
    } catch (err) {
      const waitMs = retryWaitMs(err, retriesUsed);
      // Ошибки вне списка повторов (в том числе 400/422 — про них решает
      // каскад) уходят как есть.
      if (waitMs === null) throw err;
      // «Стоп», пришедший во время предыдущей попытки (fallback отмены не
      // принимает): новую попытку не начинаем.
      if (ctx.isStopped?.()) throw new Error("остановлено");
      if (retriesUsed >= RETRY_LIMIT) throw exhaustedError(err, retriesUsed);
      await waitBeforeRetry(ctx, waitMs);
      retriesUsed += 1;
    }
  }
}

/** Ожидание повтора прерывается «стопом» так же, как `watchStop`: опросом признака. */
async function waitBeforeRetry(ctx: ModelRequestContext, ms: number): Promise<void> {
  const sleep = ctx.sleep ?? ((delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay)));
  await watchStop(sleep(ms), ctx.isStopped);
}

/** Один шаг транспорта: fetch, а при его недоступности — requestUrl/CapacitorHttp. */
async function transportStep(
  ctx: ModelRequestContext,
  step: RequestStep,
  state: { fetchDisabled: boolean },
): Promise<AssistantTurn> {
  const fetchImpl = ctx.fetchImpl;
  if (typeof fetchImpl === "function" && !state.fetchDisabled) {
    try {
      return await postFetchStep(ctx, fetchImpl, step);
    } catch (err) {
      // Fallback делает только сетевой сбой самого вызова fetch до ответа.
      // HTTP-ответы, отмены, таймауты, разбор и ошибки провайдера запрос не
      // повторяют: иначе провайдерская ошибка маскировалась бы повтором, а
      // запрос мог уйти дважды и тарифицироваться.
      if (err instanceof FetchNetworkError) {
        state.fetchDisabled = true;
        ctx.disableStreamFetch();
        return postFallbackStep(ctx, step);
      }
      throw err;
    }
  }
  return postFallbackStep(ctx, step);
}

async function postFallbackStep(ctx: ModelRequestContext, step: RequestStep): Promise<AssistantTurn> {
  const { provider, model, messages, tools } = ctx;
  let res: ApiResponse;
  try {
    res = await ctx.callApi({
      url: chatCompletionsUrl(provider),
      method: "POST",
      headers: requestHeaders(provider, true),
      body: JSON.stringify(chatRequestBody(provider, model, messages, tools, step)),
    });
  } catch (err) {
    // Дедлайн ожидания (`withDeadline`) — не сетевой сбой: таймауты не повторяем.
    if (err instanceof HttpTimeoutError) throw err;
    // Ответ не получен вовсе (сеть/CORS/устройство): тот же случай, что
    // сетевой сбой fetch до первого байта, — повтор в пределах бюджета шага.
    throw new FetchNetworkError(err instanceof Error ? err.message : String(err));
  }
  if (res.status < 200 || res.status >= 300) {
    const body = res.text.slice(0, 500);
    throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""), res.status);
  }
  // Разбор готового ответа — ошибка не из списка повторов: ответ получен целиком.
  return readTurnText(res.text);
}

async function postFetchStep(ctx: ModelRequestContext, fetchImpl: typeof fetch, step: RequestStep): Promise<AssistantTurn> {
  const { provider, model, messages, tools, onDelta } = ctx;
  const controller = new AbortController();
  ctx.onController(controller);
  // Состояние таймаута и отмены принадлежит именно этому шагу: поздний
  // fetch старого не должен влиять на новый.
  const seconds = provider.timeout;
  const timeoutText = seconds === undefined ? "" : "таймаут " + seconds + " с";
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Таймаут при fetch — простой: сначала ограничивает ожидание заголовков
  // ответа, затем перезапускается после их получения и сбрасывается на
  // каждом полученном чанке тела.
  const resetTimer = () => {
    if (seconds === undefined) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, seconds * 1000);
  };
  resetTimer();
  // Поздние дельты уже отменённого запроса в черновик не пишем.
  const liveDelta = onDelta
    ? (text: string) => {
        if (!controller.signal.aborted) onDelta(text);
      }
    : undefined;
  try {
    let res: Response;
    try {
      res = await fetchImpl(chatCompletionsUrl(provider), {
        method: "POST",
        headers: requestHeaders(provider, true),
        body: JSON.stringify(chatRequestBody(provider, model, messages, tools, step)),
        signal: controller.signal,
      });
    } catch (err) {
      // Стоп и таймаут приходят из fetch отменой — их не заворачиваем:
      // они не должны уходить в fallback.
      if (controller.signal.aborted || isAbortError(err)) throw err;
      throw new FetchNetworkError("сетевой запрос не прошёл: " + (err instanceof Error ? err.message : String(err)));
    }
    // Заголовки получены: простой дальше отсчитывается от ответа.
    resetTimer();
    if (res.status < 200 || res.status >= 300) {
      // Подсказку ожидания читаем из заголовков до чтения тела: тело ошибки
      // может не дочитаться, а статус уже решает о повторе.
      const retryAfter = retryAfterMs(res.headers.get("retry-after"), ctx.now?.() ?? Date.now());
      // Тело ошибки читаем как есть (оно попадёт в текст ошибки); решает
      // о повторе только статус, SSE/JSON здесь не разбирается.
      let text = "";
      try {
        text = await res.text();
      } catch (err) {
        // Таймаут или стоп во время чтения тела ошибки: показываем
        // отмену, а не статус.
        if (controller.signal.aborted || isAbortError(err)) throw err;
        // Тело не дочиталось: показываем статус без тела.
      }
      const body = text.slice(0, 500);
      throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""), res.status, retryAfter);
    }
    // Ответ принят (2xx): с этого момента запрос мог исполняться и
    // тарифицироваться — обрыв тела и ошибки разбора не повторяются.
    return await readFetchTurn(res, {
      onDelta: liveDelta,
      onActivity: resetTimer,
    });
  } catch (err) {
    // Таймаут и отмена пользователем показываются своими ошибками.
    const failure = streamFailure(err, { timedOut, timeoutText, aborted: controller.signal.aborted });
    if (failure) throw failure;
    // Тело ответа не дочиталось: запрос уже отправлен и мог
    // тарифицироваться, fallback не делаем — просим повторить вручную.
    if (err instanceof FetchBodyError) {
      throw new Error("соединение оборвалось при получении ответа" + (err.message ? " (" + err.message + ")" : "") + ", повтори запрос");
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    ctx.onControllerDone(controller);
  }
}
