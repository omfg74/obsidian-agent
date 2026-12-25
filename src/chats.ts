import type { ChatMessage, ContentPart, ToolCall } from "./agent.ts";
import { trimHistory, SESSION_HISTORY_CHARS_LIMIT } from "./history.ts";
import { newProviderId } from "./settings.ts";

/**
 * Версия счётчика контекста в data.json. Данные без метки писались
 * старым алгоритмом (счётчик складывал запросы) и считаются версией 1:
 * такие чаты читаются как null, новый счётчик появляется с первым usage.
 * Значение 2 — первая версия помеченного счётчика (значение заменяется).
 */
export const CONTEXT_USED_VERSION = 2;

export type ChatLine = { kind: "user" | "assistant" | "tool" | "error"; text: string };

export interface Session {
  id: string;
  title: string;
  lines: ChatLine[];
  history: ChatMessage[];
  /** Конспект предыдущей части чата (автосжатие контекста). */
  summary: string;
  imagesOmitted: boolean;
  contextUsed: number | null;
  /** Стоимость последнего запроса в валюте, как её вернул провайдер. */
  contextCost: number | null;
}

export function newSession(): Session {
  return { id: newProviderId(), title: "чат", lines: [], history: [], summary: "", imagesOmitted: false, contextUsed: null, contextCost: null };
}

export function contextLabel(used: number, limit: number | null): string {
  const text = groupDigits(used);
  if (limit === null) return text;
  return text + " / " + groupDigits(limit);
}

/** Стоимость для UI: «$0» для явного нуля, иначе до 6 знаков после запятой. */
export function costLabel(cost: number): string {
  return "$" + String(parseFloat(cost.toFixed(6)));
}

/**
 * Размер контекста равен prompt + completion последнего запроса:
 * промпт уже содержит всю историю чата, накопление задваивало.
 */
export function nextContextUsed(usage: { prompt: number; completion: number }): number {
  return usage.prompt + usage.completion;
}

function groupDigits(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function sessionTitle(lines: ChatLine[]): string {
  const text = lines.find((line) => line.kind === "user")?.text.trim() ?? "";
  if (!text) return "чат";
  return text.length > 40 ? text.slice(0, 40) + "…" : text;
}

export function stripImages(history: ChatMessage[]): { history: ChatMessage[]; imagesOmitted: boolean } {
  let imagesOmitted = false;
  const next = history.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const parts = message.content.filter((part) => part.type !== "image_url");
    if (parts.length === message.content.length) return message;
    imagesOmitted = true;
    return { ...message, content: textContent(parts) };
  });
  return { history: next, imagesOmitted };
}

function textContent(parts: ContentPart[]): string | ContentPart[] {
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}

/**
 * Копия чата для data.json: история без картинок и по размеру, счётчик
 * контекста только если она описывает ту же историю, что видела модель.
 * Если stripImages убрал картинки или trimHistory отбросил ходы, старый
 * снимок contextUsed сохранённую историю уже не описывает — он обнуляется.
 * История в памяти при этом не меняется.
 */
export function sessionForSave(session: Session): Session {
  const stored = stripImages(session.history);
  const trimmed = trimHistory(stored.history, SESSION_HISTORY_CHARS_LIMIT);
  return {
    ...session,
    history: trimmed.history,
    imagesOmitted: session.imagesOmitted || stored.imagesOmitted,
    contextUsed: stored.imagesOmitted || trimmed.droppedTurns > 0 ? null : session.contextUsed,
    contextCost: stored.imagesOmitted || trimmed.droppedTurns > 0 ? null : session.contextCost,
  };
}

export function sessionsFromSaved(saved: unknown): { sessions: Session[]; sessionId: string } | null {
  if (!saved || typeof saved !== "object" || !("sessions" in saved)) return null;
  const data = saved as Record<string, unknown>;
  if (!Array.isArray(data.sessions)) throw new Error("список чатов повреждён");
  // Без метки сохранённый contextUsed мог быть посчитан старым
  // алгоритмом и читается как null; при метке значение проверяется строго.
  const trusted = data.contextUsedVersion === CONTEXT_USED_VERSION;
  const ids = new Set<string>();
  const sessions = data.sessions.map((item) => {
    const session = readSession(item, trusted);
    if (ids.has(session.id)) throw new Error("чаты с одинаковым id");
    ids.add(session.id);
    return session;
  });
  const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
  return { sessions, sessionId };
}

function readSession(item: unknown, trusted: boolean): Session {
  if (!item || typeof item !== "object") throw new Error("чат повреждён");
  const row = item as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id.trim()) throw new Error("чат без id");
  if (typeof row.title !== "string") throw new Error("чат без названия");
  if (!Array.isArray(row.lines) || !Array.isArray(row.history)) throw new Error("чат повреждён");
  if (typeof row.imagesOmitted !== "boolean") throw new Error("чат повреждён");
  // Старый data.json без summary читается: конспект появится при первом сжатии.
  if (row.summary !== undefined && typeof row.summary !== "string") throw new Error("чат повреждён");
  return {
    id: row.id.trim(),
    title: row.title.trim(),
    lines: row.lines.map(readLine),
    history: row.history.map(readMessage),
    summary: typeof row.summary === "string" ? row.summary : "",
    imagesOmitted: row.imagesOmitted,
    contextUsed: trusted ? readContextUsed(row.contextUsed) : null,
    contextCost: trusted ? readContextCost(row.contextCost) : null,
  };
}

function readContextUsed(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error("чат повреждён");
  return value;
}

function readContextCost(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("чат повреждён");
  return value;
}

function readLine(item: unknown): ChatLine {
  if (!item || typeof item !== "object") throw new Error("строка чата повреждена");
  const row = item as Record<string, unknown>;
  if (row.kind !== "user" && row.kind !== "assistant" && row.kind !== "tool" && row.kind !== "error") throw new Error("строка чата повреждена");
  if (typeof row.text !== "string") throw new Error("строка чата повреждена");
  return { kind: row.kind, text: row.text };
}

function readMessage(item: unknown): ChatMessage {
  if (!item || typeof item !== "object") throw new Error("сообщение чата повреждено");
  const row = item as Record<string, unknown>;
  if (row.role !== "user" && row.role !== "assistant" && row.role !== "tool" && row.role !== "system") throw new Error("сообщение чата повреждено");
  const message: ChatMessage = { role: row.role, content: readContent(row.content) };
  if (row.tool_call_id !== undefined) {
    if (typeof row.tool_call_id !== "string" || !row.tool_call_id) throw new Error("сообщение чата повреждено");
    message.tool_call_id = row.tool_call_id;
  }
  if (row.tool_calls !== undefined) {
    if (!Array.isArray(row.tool_calls)) throw new Error("сообщение чата повреждено");
    message.tool_calls = row.tool_calls.map(readToolCall);
  }
  return message;
}

function readContent(value: unknown): ChatMessage["content"] {
  if (value === null || typeof value === "string") return value;
  if (!Array.isArray(value)) throw new Error("сообщение чата повреждено");
  return value.map((part) => {
    if (!part || typeof part !== "object") throw new Error("сообщение чата повреждено");
    const row = part as Record<string, unknown>;
    if (row.type !== "text" || typeof row.text !== "string") throw new Error("сообщение чата повреждено");
    return { type: "text", text: row.text };
  });
}

function readToolCall(item: unknown): ToolCall {
  if (!item || typeof item !== "object") throw new Error("вызов инструмента повреждён");
  const row = item as Record<string, unknown>;
  const fn = row.function;
  if (typeof row.id !== "string" || !row.id || !fn || typeof fn !== "object") throw new Error("вызов инструмента повреждён");
  const func = fn as Record<string, unknown>;
  if (typeof func.name !== "string" || typeof func.arguments !== "string") throw new Error("вызов инструмента повреждён");
  return { id: row.id, type: "function", function: { name: func.name, arguments: func.arguments } };
}
