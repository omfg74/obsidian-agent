export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface SearchResult {
  hits: SearchHit[];
  truncated: boolean;
  /** Сколько файлов-кандидатов не удалось прочитать и пропустить. */
  unreadable?: number;
}

export const SEARCH_MATCH_LIMIT = 50;
export const SEARCH_OUTPUT_LIMIT = 6000;
export const SEARCH_LINE_LIMIT = 200;
export const SEARCH_QUERY_LIMIT = 200;
export const SEARCH_EXTENSIONS: ReadonlySet<string> = new Set(["md", "markdown", "txt"]);

/** Обрезает до лимита символов, не разрывая суррогатную пару. */
function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return text.slice(0, end);
}

export function searchArgs(args: Record<string, unknown>): { query: string; path: string } {
  const raw = args.query;
  if (typeof raw !== "string") throw new Error("search_vault: query должен быть строкой");
  const query = raw.trim();
  if (!query) throw new Error("search_vault: пустой запрос");
  if (/[\n\r]/.test(query)) throw new Error("search_vault: поиск идёт построчно, запрос должен быть одной строкой");
  if (query.length > SEARCH_QUERY_LIMIT) throw new Error("search_vault: запрос длиннее " + SEARCH_QUERY_LIMIT + " символов");
  let path = "";
  if (Object.prototype.hasOwnProperty.call(args, "path") && args.path !== undefined) {
    const rawPath = args.path;
    if (typeof rawPath !== "string") throw new Error("search_vault: path должен быть строкой");
    path = rawPath.trim().split("/").filter((part) => part !== "").join("/");
    if (path === ".obsidian" || path.startsWith(".obsidian/")) throw new Error("папку .obsidian не читаю");
    if (path.split("/").some((part) => part.startsWith("."))) throw new Error("такой путь читать нельзя");
  }
  return { query, path };
}

export function searchablePath(path: string, prefix = ""): boolean {
  if (!path) return false;
  if (path.split("/").some((part) => part.startsWith("."))) return false;
  const last = path.slice(path.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  if (dot < 0) return false;
  if (!SEARCH_EXTENSIONS.has(last.slice(dot + 1).toLowerCase())) return false;
  if (!prefix) return true;
  return path === prefix || path.startsWith(prefix + "/");
}

export function searchInText(path: string, text: string, query: string, limit: number): { hits: SearchHit[]; truncated: boolean } {
  const cap = limit <= 0 ? SEARCH_MATCH_LIMIT : limit;
  const needle = query.toLowerCase();
  const lines = text.split("\n");
  const hits: SearchHit[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.toLowerCase().indexOf(needle) < 0) continue;
    // Следующее совпадение после лимита означает «ещё есть»; если их не было, выдача полная.
    if (hits.length >= cap) return { hits, truncated: true };
    const snippet = line.replace(/\s+/g, " ").trim();
    hits.push({ path, line: index + 1, text: snippet.length > SEARCH_LINE_LIMIT ? clip(snippet, SEARCH_LINE_LIMIT) + "…" : snippet });
  }
  return { hits, truncated: false };
}

export function formatSearchHits(query: string, result: SearchResult): string {
  const { hits, truncated, unreadable } = result;
  if (hits.length === 0) {
    const empty = "ничего не найдено: " + query;
    return unreadable ? empty + "\n(не читался " + unreadable + " файлов)" : empty;
  }
  const lines: string[] = [];
  let total = 0;
  let cut = truncated;
  for (const hit of hits) {
    const line = hit.path + ":" + hit.line + ": " + hit.text;
    const extra = lines.length === 0 ? line.length : line.length + 1;
    if (total + extra > SEARCH_OUTPUT_LIMIT) {
      if (lines.length === 0) lines.push(clip(line, SEARCH_OUTPUT_LIMIT - 1) + "…");
      cut = true;
      break;
    }
    lines.push(line);
    total += extra;
  }
  if (cut) {
    const shown = lines.length;
    lines.push("(обрезано: показаны " + shown + " совпадений)");
  }
  if (unreadable) lines.push("(не читался " + unreadable + " файлов)");
  return lines.join("\n");
}