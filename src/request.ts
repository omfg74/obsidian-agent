import { readTurnText, type AssistantTurn, type ChatMessage, type visibleTools } from "./agent.ts";
import type { HttpInit } from "./http.ts";
import { chatCompletionsUrl, requestHeaders, type Provider } from "./settings.ts";
import { FetchBodyError, FetchNetworkError, isAbortError, readFetchTurn, streamFailure } from "./stream.ts";

/** Набор инструментов, уходящий в запрос (результат `visibleTools`). */
export type ToolSet = ReturnType<typeof visibleTools>;

/** HTTP-ответ провайдера не-2xx: не считается недоступностью fetch, fallback не делает. */
export class ModelHttpError extends Error {}

/** Ответ `callApi` (requestUrl/CapacitorHttp): статус и уже целиком прочитанное тело. */
export type ApiResponse = { status: number; text: string };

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
  /** Текущий запрос для кнопки «стоп». */
  onController: (controller: AbortController) => void;
  /** Запрос завершился: снять контроллер, если он всё ещё текущий. */
  onControllerDone: (controller: AbortController) => void;
}

/**
 * Один запрос к модели: основной путь — `fetch` со стримингом и отменой,
 * при недоступности `fetch` (сеть/CORS) — прежний `requestUrl`/`CapacitorHttp`.
 * Вынесено из `main.ts`, чтобы проверяться тестами без Obsidian.
 */
export async function sendModelRequest(ctx: ModelRequestContext): Promise<AssistantTurn> {
  const fetchImpl = ctx.fetchImpl;
  if (typeof fetchImpl !== "function" || ctx.streamFetchDisabled) {
    return postFallback(ctx);
  }
  try {
    return await postFetch(ctx, fetchImpl);
  } catch (err) {
    // Fallback делает только сетевой сбой самого вызова fetch до ответа.
    // HTTP-ответы, отмены, таймауты, разбор и ошибки провайдера запрос не
    // повторяют: иначе провайдерская ошибка маскировалась бы повтором, а
    // запрос мог уйти дважды и тарифицироваться.
    if (!(err instanceof FetchNetworkError)) throw err;
    ctx.disableStreamFetch();
    return postFallback(ctx);
  }
}

async function postFallback(ctx: ModelRequestContext): Promise<AssistantTurn> {
  const { provider, model, messages, tools } = ctx;
  const res = await ctx.callApi({
    url: chatCompletionsUrl(provider),
    method: "POST",
    headers: requestHeaders(provider, true),
    body: JSON.stringify({ model, messages, tools, stream: true, stream_options: { include_usage: true } }),
  });
  if (res.status < 200 || res.status >= 300) {
    const body = res.text.slice(0, 500);
    throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""));
  }
  return readTurnText(res.text);
}

async function postFetch(ctx: ModelRequestContext, fetchImpl: typeof fetch): Promise<AssistantTurn> {
  const { provider, model, messages, tools, onDelta } = ctx;
  const controller = new AbortController();
  ctx.onController(controller);
  // Состояние таймаута и отмены принадлежит именно этому запросу: поздний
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
        body: JSON.stringify({ model, messages, tools, stream: true, stream_options: { include_usage: true } }),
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
      throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""));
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
