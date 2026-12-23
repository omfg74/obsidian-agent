import { readTurnText, type AssistantTurn, type ChatMessage, type visibleTools } from "./agent.ts";
import type { HttpInit } from "./http.ts";
import { chatCompletionsUrl, requestHeaders, type Provider } from "./settings.ts";
import { FetchBodyError, FetchNetworkError, isAbortError, readFetchTurn, streamFailure } from "./stream.ts";

/** Набор инструментов, уходящий в запрос (результат `visibleTools`). */
export type ToolSet = ReturnType<typeof visibleTools>;

/** HTTP-ответ провайдера не-2xx: не считается недоступностью fetch, fallback не делает. */
export class ModelHttpError extends Error {
  /** HTTP-статус ответа провайдера: 400/422 дают право на повтор шага каскада. */
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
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
  /** Запрос остановлен («стоп»): последующие шаги каскада не отправляем. */
  isStopped?: () => boolean;
  /** Текущий запрос для кнопки «стоп». */
  onController: (controller: AbortController) => void;
  /** Запрос завершился: снять контроллер, если он всё ещё текущий. */
  onControllerDone: (controller: AbortController) => void;
}

/**
 * Запрос к модели с каскадом совместимости: шаги `requestSteps`, переход на
 * следующий только при HTTP 400/422. Основной путь каждого шага — `fetch`
 * со стримингом и отменой, при недоступности `fetch` (сеть/CORS) — прежний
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
      // Повтор даёт только явный отказ сервера на тело запроса (400/422):
      // 401/403/404/429/5xx, отмены, таймауты и разбор не повторяются.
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

/** Один шаг каскада: fetch, а при его недоступности — requestUrl/CapacitorHttp. */
async function sendStep(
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
  const res = await ctx.callApi({
    url: chatCompletionsUrl(provider),
    method: "POST",
    headers: requestHeaders(provider, true),
    body: JSON.stringify(chatRequestBody(provider, model, messages, tools, step)),
  });
  if (res.status < 200 || res.status >= 300) {
    const body = res.text.slice(0, 500);
    throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""), res.status);
  }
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
      throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""), res.status);
    }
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
