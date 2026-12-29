import { readTurnText, TurnReader, type AssistantTurn } from "./agent.ts";

export interface FetchTurnOptions {
  onDelta?: (text: string) => void;
  /** Вызывается на каждый полученный кусок тела (для сброса таймаута простоя). */
  onActivity?: () => void;
}

/**
 * Сам вызов fetch (или `callApi` на fallback) упал до ответа: сеть недоступна,
 * CORS или устройство не отдало ответ. На fetch-пути — единственная ошибка,
 * дающая право на fallback через requestUrl; на fallback-пути — ошибка из
 * списка повторов (`sendStep` в `src/request.ts`), запрос до первого байта
 * никто не исполнял. Остальные ошибки — HTTP-ответы, отмены, таймауты,
 * разбор, ошибки провайдера и обрыв соединения на теле ответа — запрос не
 * повторяют: провайдерская ошибка маскировалась бы повтором, а запрос мог
 * уйти дважды и тарифицироваться.
 */
export class FetchNetworkError extends Error {}

/**
 * Тело ответа не дочиталось (сеть оборвалась или сломался поток данных),
 * кроме отмены пользователем/таймаутом: запрос уже отправлен и мог
 * тарифицироваться, поэтому fallback не делаем — просим повторить вручную.
 */
export class FetchBodyError extends Error {}

/** Отмена распознаётся по имени: среда может вернуть ошибку отмены не как экземпляр Error. */
export function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "AbortError";
}

/**
 * Состояние одного запроса к модели. Таймаут и отмена принадлежат именно
 * ему (флаги живут в замыкании запроса), поэтому поздние ошибки старого
 * запроса не влияют на новый.
 */
export interface StreamRequestState {
  /** Таймер простоя уже сработал и отменил запрос. */
  timedOut: boolean;
  /** Текст ошибки таймаута («таймаут N с»). */
  timeoutText: string;
  /** Сигнал запроса уже отменён (стоп или таймаут). */
  aborted: boolean;
}

/**
 * Ошибка запроса к модели — это таймаут или отмена пользователем? Тогда
 * возвращается своя ошибка с русским текстом; иначе null, и ошибку надо
 * пробрасывать как есть (разбор, провайдер, внутренний сбой).
 */
export function streamFailure(err: unknown, state: StreamRequestState): Error | null {
  if (!state.timedOut && !state.aborted && !isAbortError(err)) return null;
  return new Error(state.timedOut ? state.timeoutText : "остановлено");
}

/** Первый непробельный символ текста или "" (для подглядывания за началом тела). */
function firstNonSpace(text: string): string {
  for (const char of text) {
    if (!/\s/.test(char)) return char;
  }
  return "";
}

/** Чтение куска тела: отмена уходит как есть, остальные сбои — `FetchBodyError`. */
async function readBody<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new FetchBodyError(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Читает тело fetch-ответа: SSE инкрементально или JSON целиком.
 * Бросает обычные Error с русским текстом; отмену пробрасывает как есть,
 * сбой чтения тела оборачивает в `FetchBodyError`.
 */
export async function readFetchTurn(res: Response, options?: FetchTurnOptions): Promise<AssistantTurn> {
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  const jsonMode = type.indexOf("application/json") >= 0;
  if (!res.body || typeof res.body.getReader !== "function") {
    return readTurnText(await readBody(() => res.text()));
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const onActivity = options?.onActivity;
  try {
    if (jsonMode) {
      let raw = "";
      for (;;) {
        const chunk = await readBody(() => reader.read());
        if (chunk.done) break;
        onActivity?.();
        raw += decoder.decode(chunk.value, { stream: true });
      }
      onActivity?.();
      return readTurnText(raw + decoder.decode());
    }
    // Сервер может проигнорировать stream: true и вернуть обычный JSON
    // с чужим content-type: подглядываем за первым непробельным символом.
    let raw = "";
    let sse: TurnReader | null = null;
    let peeking = true;
    for (;;) {
      const chunk = await readBody(() => reader.read());
      if (chunk.done) break;
      onActivity?.();
      const text = decoder.decode(chunk.value, { stream: true });
      if (sse) {
        sse.feed(text);
        continue;
      }
      raw += text;
      if (!peeking) continue;
      const first = firstNonSpace(raw);
      if (!first) continue;
      peeking = false;
      if (first === "{") continue; // JSON: дальше просто копить, дельты не шлём.
      sse = new TurnReader(options?.onDelta);
      sse.feed(raw);
      raw = "";
    }
    const tail = decoder.decode();
    if (sse) {
      if (tail) sse.feed(tail);
      return sse.finish();
    }
    return readTurnText(raw + tail);
  } finally {
    reader.cancel().catch(() => undefined);
  }
}