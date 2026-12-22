import type { ChatMessage } from "./agent.ts";
import { DEFAULT_HISTORY_KEEP } from "./settings.ts";

/** Результаты короче этого не сворачиваем: заглушка почти такого же размера. */
export const COMPACT_MIN_CHARS = 1000;
/** Предел размера истории одного чата при записи в data.json (в символах JSON). */
export const SESSION_HISTORY_CHARS_LIMIT = 2_000_000;
export const HIDDEN_PREFIX = "результат инструмента скрыт (";

export function hiddenToolResult(length: number): string {
  return HIDDEN_PREFIX + length + " символов). Если результат снова нужен, вызови инструмент ещё раз.";
}

export interface CompactResult {
  history: ChatMessage[];
  compacted: number; // сколько сообщений заменено
  savedChars: number; // на сколько символов стало меньше
}

/**
 * Заменяет старые результаты инструментов короткой заглушкой. Свежими
 * считаются сообщения role "tool", для которых правее меньше `keep` штук:
 * последние `keep` результатов остаются целиком. Короткие результаты и уже
 * свёрнутые не трогаются. Исходный массив не мутируется.
 */
export function compactHistory(history: ChatMessage[], keep: number): CompactResult {
  const limit = Number.isInteger(keep) && keep >= 0 ? keep : DEFAULT_HISTORY_KEEP;
  // toolsFrom[index] — сколько результатов инструментов стоит в истории,
  // считая сообщение index. Сообщение свежее, если toolsFrom[index] <= limit.
  const toolsFrom = new Array<number>(history.length);
  let tools = 0;
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === "tool") tools++;
    toolsFrom[index] = tools;
  }
  let compacted = 0;
  let savedChars = 0;
  const next = history.map((message, index) => {
    if (message.role !== "tool" || typeof message.content !== "string") return message;
    if (toolsFrom[index] <= limit) return message;
    if (message.content.startsWith(HIDDEN_PREFIX)) return message;
    if (message.content.length < COMPACT_MIN_CHARS) return message;
    const hidden = hiddenToolResult(message.content.length);
    compacted++;
    savedChars += message.content.length - hidden.length;
    return { ...message, content: hidden };
  });
  return { history: next, compacted, savedChars };
}

/** Группы сообщений, каждая начинается с нового пользовательского хода. */
export function splitTurns(history: ChatMessage[]): ChatMessage[][] {
  const turns: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  for (let index = 0; index < history.length; index++) {
    const message = history[index];
    let starts = index === 0;
    if (!starts && message.role === "user") {
      const prev = history[index - 1];
      // Продолжение текущего хода: картинка от view_image (после tool
      // идёт user) и защита от нестандартной истории с tool_calls.
      const continues = prev.role === "tool" || (prev.role === "assistant" && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0);
      starts = !continues;
    }
    if (starts && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) turns.push(current);
  return turns;
}

/** Размер истории в символах JSON: сумма длин сериализованных сообщений. */
export function historySize(history: ChatMessage[]): number {
  return history.reduce((size, message) => size + JSON.stringify(message).length, 0);
}

export interface TrimResult {
  history: ChatMessage[];
  droppedTurns: number;
}

/**
 * Оставляет самые новые целые ходы, пока JSON истории не влезет в maxChars.
 * Пара assistant(tool_calls) → tool не разрывается: отбрасываются только
 * целые ходы. Если ходов не больше одного (в том числе один разросшийся
 * ход), возвращается исходный массив как есть: обрезать середину хода
 * (tool-пары) нельзя. Исходный массив не мутируется.
 */
export function trimHistory(history: ChatMessage[], maxChars: number): TrimResult {
  let size = historySize(history);
  if (size <= maxChars) return { history, droppedTurns: 0 };
  const turns = splitTurns(history);
  if (turns.length <= 1) return { history, droppedTurns: 0 };
  let droppedTurns = 0;
  while (turns.length > 1 && size > maxChars) {
    const oldest = turns.shift() as ChatMessage[];
    size -= historySize(oldest);
    droppedTurns++;
  }
  const flat = turns.reduce<ChatMessage[]>((all, turn) => all.concat(turn), []);
  return { history: flat, droppedTurns };
}