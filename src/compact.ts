import type { ChatMessage } from "./agent.ts";
import { splitTurns } from "./history.ts";

/** Порог заполнения окна, при котором включается автосжатие. */
export const COMPACT_RATIO = 0.8;
/** Сколько последних пользовательских ходов не сворачиваем при автосжатии. */
export const COMPACT_KEEP_TURNS = 2;
/** Максимальная длина расшифровки, отправляемой в один запрос сжатия. */
export const MAX_SUMMARY_INPUT_CHARS = 60_000;

/** Обрезает длинный фрагмент расшифровки с явной пометкой. */
function clamp(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + " …(обрезано)";
}

/** Текст сообщения для расшифровки: части склеиваются, картинка — плейсхолдер. */
function messageText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (part.type === "image_url" ? "[картинка]" : part.text)).join(" ");
  }
  return "";
}

/**
 * Нужно ли автосжатие: окно модели известно, контекст заполнен на
 * COMPACT_RATIO и выше и в истории есть ходы старше keepTurns. При
 * неизвестном окне автосжатие не запускается.
 */
export function needsCompaction(
  contextUsed: number | null,
  limit: number | null,
  history: ChatMessage[],
  keepTurns?: number,
): boolean {
  if (contextUsed === null || limit === null || limit <= 0) return false;
  if (contextUsed < limit * COMPACT_RATIO) return false;
  return splitForSummary(history, keepTurns ?? COMPACT_KEEP_TURNS) !== null;
}

/**
 * Делит историю на сворачиваемую часть (older) и хвост из последних
 * keepTurns ходов (recent). Ход считается по границам splitTurns: ход с
 * tool_calls и последующий user с картинкой — один ход. Нечего сворачивать
 * (ходов не больше keepTurns) — null. Вход не мутируется.
 */
export function splitForSummary(
  history: ChatMessage[],
  keepTurns: number,
): { older: ChatMessage[]; recent: ChatMessage[] } | null {
  const keep = Number.isInteger(keepTurns) && keepTurns >= 1 ? keepTurns : COMPACT_KEEP_TURNS;
  const turns = splitTurns(history);
  if (turns.length <= keep) return null;
  const older = turns.slice(0, turns.length - keep).reduce<ChatMessage[]>((all, turn) => all.concat(turn), []);
  const recent = turns.slice(turns.length - keep).reduce<ChatMessage[]>((all, turn) => all.concat(turn), []);
  return { older, recent };
}

/**
 * Плоский текст истории для модели: реплики «Пользователь:», «Ассистент:»,
 * «Результат инструмента:». Картинки заменяются на «[картинка]», результаты
 * инструментов и пользовательские блоки обрезаются до 2000 символов,
 * аргументы вызовов — до 500. System-сообщения пропускаются.
 */
export function transcriptForSummary(history: ChatMessage[]): string {
  const blocks: string[] = [];
  for (const message of history) {
    if (message.role === "user") {
      blocks.push("Пользователь: " + clamp(messageText(message.content), 2000));
    } else if (message.role === "assistant") {
      const text = messageText(message.content);
      blocks.push("Ассистент: " + (text || "(без текста)"));
      for (const call of message.tool_calls ?? []) {
        blocks.push("[вызов инструмента " + call.function.name + "] " + clamp(call.function.arguments, 500));
      }
    } else if (message.role === "tool") {
      blocks.push("Результат инструмента: " + clamp(messageText(message.content), 2000));
    }
  }
  return blocks.join("\n");
}

/** Пара сообщений для запроса сжатия: инструкция и конспект с расшифровкой. */
export function summaryRequestMessages(existingSummary: string, transcript: string): ChatMessage[] {
  return [
    {
      role: "system",
      content:
        "Ты сжимаешь предыдущую часть диалога пользователя с агентом в Obsidian. " +
        "Сохрани: что просил пользователь, какие файлы и пути упоминались, что уже сделано, " +
        "принятые решения и незавершённые задачи. Не выдумывай факты. " +
        "Пиши по-русски, кратко, списком или абзацами. Верни только конспект без вступления.",
    },
    {
      role: "user",
      content:
        (existingSummary.trim() ? "Уже есть конспект:\n" + existingSummary.trim() + "\n\n" : "") +
        "Новые сообщения для добавления в конспект:\n" + transcript,
    },
  ];
}

/**
 * Режет расшифровку на куски не длиннее maxChars: сначала по границам строк,
 * одна строка длиннее лимита режется на куски по maxChars. Пустые куски не
 * создаются; пустая расшифровка даёт []. Куски, разделённые границей строк,
 * склеиваются через "\n"; куски одной длинной строки — через "" (порядок
 * сохраняется, текст покрывается целиком).
 */
export function chunkTranscript(transcript: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new Error("лимит куска должен быть целым числом не меньше 1");
  if (transcript === "") return [];
  if (transcript.length <= maxChars) return [transcript];
  const chunks: string[] = [];
  let current: string | null = null;
  for (const line of transcript.split("\n")) {
    let rest = line;
    while (rest.length > maxChars) {
      if (current !== null) {
        if (current !== "") chunks.push(current);
        current = null;
      }
      chunks.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    if (current === null) {
      current = rest;
    } else if (current.length + 1 + rest.length <= maxChars) {
      current += "\n" + rest;
    } else {
      if (current !== "") chunks.push(current);
      current = rest;
    }
  }
  if (current !== null && current !== "") chunks.push(current);
  return chunks;
}

/**
 * Сжимает историю в конспект: старые ходы прогоняются через summarize
 * кусками по MAX_SUMMARY_INPUT_CHARS, конспект дописывается к
 * existingSummary. Возвращает конспект, хвост из последних keepTurns ходов
 * и число убранных сообщений. Исходная история не мутируется; при ошибке
 * или стопе исключение уходит наверх, состояние вызывающего не меняется.
 */
export async function compactHistoryWithModel(input: {
  history: ChatMessage[];
  existingSummary: string;
  keepTurns: number;
  summarize: (messages: ChatMessage[]) => Promise<string>;
  onStep?: (info: { chunk: number; chunks: number }) => void;
  shouldStop?: () => boolean;
}): Promise<{ summary: string; recent: ChatMessage[]; removed: number }> {
  if (input.shouldStop?.()) throw new Error("остановлено");
  const split = splitForSummary(input.history, input.keepTurns);
  if (split === null) throw new Error("нечего сжимать");
  const chunks = chunkTranscript(transcriptForSummary(split.older), MAX_SUMMARY_INPUT_CHARS);
  if (chunks.length === 0) throw new Error("нечего сжимать");
  let summary = input.existingSummary.trim();
  for (let index = 0; index < chunks.length; index++) {
    if (input.shouldStop?.()) throw new Error("остановлено");
    input.onStep?.({ chunk: index + 1, chunks: chunks.length });
    const next = (await input.summarize(summaryRequestMessages(summary, chunks[index]))).trim();
    if (next === "") throw new Error("модель вернула пустой конспект");
    summary = next;
    if (input.shouldStop?.()) throw new Error("остановлено");
  }
  return { summary, recent: split.recent, removed: split.older.length };
}