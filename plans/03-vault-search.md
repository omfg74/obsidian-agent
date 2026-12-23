# План 03. Поиск по хранилищу и чтение заметки по строкам

> Реализация следовала этому плану, но часть контрактов изменена по итогам
> ревью и описана в `SPEC.md` (§7, §13), а не в этом тексте: семантика
> пометки обрезки (ставится, когда полнота не гарантирована — за лимитом
> нашлось ещё совпадение либо остались непросмотренные файлы, а не при
> самом достижении лимита), подсчёт и репорт нечитаемых файлов
> вместо молчаливого пропуска, отклонение многострочного `query`,
> нормализация `path` и проверка аргументов `read_note` до чтения файла.

## 1. Проблема

Сейчас агент может только перечислить папку (`list_folder`) и прочитать
заметку целиком или куском по 100 000 символов (`read_note`). Чтобы найти
упоминание, модель вынуждена читать большие файлы целиком — это дорого по
токенам и часто упирается в лимит окна. Нужно:

1. Инструмент `search_vault` — поиск подстроки по текстовым заметкам
   хранилища с выдачей `путь:строка: текст`.
2. В `read_note` — чтение заданного диапазона строк (`startLine`, `endLine`),
   чтобы после поиска прочитать только нужное место.

## 2. Ограничения и контракт

- Поиск **без регулярных выражений**: только буквальная подстрока,
  регистр не важен. Это исключает ReDoS и непонятные модели ошибки.
- Поиск идёт по файлам с расширениями `md`, `markdown`, `txt` (без точки,
  регистр расширения не важен). Остальные файлы (картинки, pdf, docx,
  canvas, json и т. п.) пропускаются.
- Пути с сегментом `.obsidian` (сам `.obsidian` или начинается с `.obsidian/`)
  не читаются и не показываются. Также пропускать папки/файлы, начинающиеся
  с точки (`.trash`, `.git` и т. п.), кроме обычных корневых файлов: правило
  простое — любой сегмент пути, начинающийся с `.`, исключает файл.
- `search_vault` только читает — доступен во всех четырёх режимах
  (`chat`, `write`, `delete`, `all`), как `read_note` и `view_image`.
- Лимиты выдачи: не больше 50 совпадений и не больше 6000 символов текста
  ответа. При достижении любого лимита добавить в конец строку
  `"(показаны первые N совпадений)"` или `"(обрезано: показаны N совпадений)"`.
- Все тексты ошибок и описания инструмента — по-русски.

## 3. Затрагиваемые файлы

- новый `src/search.ts` — чистые функции поиска и форматирования;
- новый `src/search.test.ts`;
- `src/note-text.ts` — функция `sliceLines` для диапазона строк;
- `src/note-text.test.ts` — тесты `sliceLines`;
- `src/agent.ts` — описание инструмента `search_vault`, `TOOLS`,
  `MODE_NAMES`, подсказки `modeRules`/`systemPrompt`, описание
  `read_note`;
- `src/vault.ts` — расширение `VaultFs`, диспетчер `search_vault`,
  обновление `read_note`;
- `src/vault.test.ts` или `src/agent.test.ts` — тесты `dispatchTool` с
  фейковым `VaultFs` (в проекте тесты `dispatchTool` лежат в
  `src/agent.test.ts`;
- `src/main.ts` — реализация метода `files()` в `vaultFs()`;
- `SPEC.md` (§5, §6 матрица, §6.1, §7, §12.3 при необходимости, §13, §16) и
  `README.md`.

## 4. `src/search.ts`

```ts
export interface SearchHit {
  path: string;
  line: number;   // 1-based
  text: string;   // обрезанный текст строки
}

export interface SearchResult {
  hits: SearchHit[];
  truncated: boolean; // true, если сработал лимит совпадений или вывода
}

export const SEARCH_MATCH_LIMIT = 50;
export const SEARCH_OUTPUT_LIMIT = 6000;
export const SEARCH_LINE_LIMIT = 200;
export const SEARCH_QUERY_LIMIT = 200;
export const SEARCH_EXTENSIONS: ReadonlySet<string> = new Set(["md", "markdown", "txt"]);

export function searchArgs(args: Record<string, unknown>): { query: string; path: string };
export function searchablePath(path: string): boolean;
export function searchInText(path: string, text: string, query: string, limit: number): { hits: SearchHit[]; truncated: boolean };
export function formatSearchHits(query: string, result: SearchResult): string;
```

### 4.1 `searchArgs`

- `query`: обязательная строка. Взять `args.query`, проверить тип (иначе
  `throw new Error("search_vault: query должен быть строкой")`).
  `trim()`. Пустая → `"search_vault: пустой запрос"`.
  Длина больше `SEARCH_QUERY_LIMIT` → `"search_vault: запрос длиннее 200 символов"`.
- `path`: необязательная строка — префикс папки для ограничения поиска.
  - отсутствует или `undefined` → `""`;
  - не строка → `"search_vault: path должен быть строкой"`;
  - обрезать пробелы, убрать ведущие и хвостовые `/`;
  - если после нормализации путь содержит `.obsidian` или любой сегмент
    начинается с `.` — `throw new Error("папку .obsidian не читаю")` (или
    общее «такой путь читать нельзя»). Проще: при поиске такие файлы всё
    равно отфильтруются; отклонять явный `.obsidian` в аргументе.
- Возвращает нормализованные значения.

### 4.2 `searchablePath`

- Отбросить пустой путь.
- Разделить по `/`: если любой сегмент начинается с `.` → `false`.
- Расширение: часть после последней точки в последнем сегменте, в нижнем
  регистре; если точки нет → `false`.
- `SEARCH_EXTENSIONS.has(ext)`.
- Проверка префикса `path` (если задан): путь файла равен `path` (это
  может быть папка — тогда файлов не будет) или начинается с `path + "/"`.

### 4.3 `searchInText`

- Регистронезависимый поиск: `const needle = query.toLowerCase();` и
  `text.toLowerCase()` (для кириллицы корректно работает; не использовать
  `toLocaleLowerCase` без локали).
- Разбить текст на строки `text.split("\n")`. Для каждой строки `index`
  с 1-based номером `line = index + 1`:
  - если `lowerLine.indexOf(needle) < 0` — пропустить;
  - `snippet = line.replace(/\s+/g, " ").trim()` (табуляции и кратные
    пробелы сжать); если `snippet.length > SEARCH_LINE_LIMIT` — обрезать до
    `SEARCH_LINE_LIMIT` и добавить `"…"`;
  - добавить `{ path, line, text: snippet }`;
  - если достигли `limit` (параметр, вызывающий передаёт
    `SEARCH_MATCH_LIMIT`) — вернуть `{ hits, truncated: true }` немедленно.
- `limit <= 0` считать как `SEARCH_MATCH_LIMIT`.
- Пустой текст/пустой query не сюда — валидируется раньше.

### 4.4 `formatSearchHits`

- Если `hits.length === 0` → `"ничего не найдено: " + query`.
- Каждое совпадение — отдельная строка:
  `hit.path + ":" + hit.line + ": " + hit.text`.
- Собирать строки, пока суммарная длина с разделителями `"\n"` не
  превысит `SEARCH_OUTPUT_LIMIT`. Если очередная строка не влезает:
  - если уже что-то набрано — прекратить, `truncated = true`;
  - если это первая строка и она одна длиннее лимита — жёстко обрезать её
    до `SEARCH_OUTPUT_LIMIT` и добавить `"…"` (не возвращать пустоту).
- В конец, если `truncated` (из результата или из-за лимита вывода),
  добавить `"\n(обрезано: показаны " + lines.length + " совпадений)"`.
  Если сработал лимит совпадений (50), текст тот же.
- Итоговая длина не должна превышать `SEARCH_OUTPUT_LIMIT` плюс длина
  короткой служебной пометки (пометку можно добавить сверх лимита).

## 5. Изменения в `agent.ts`

### 5.1 Описание инструмента

В массив `TOOLS` после `read_note` добавить:

```ts
{
  type: "function",
  function: {
    name: "search_vault",
    description:
      "Найти строку по буквальному тексту в заметках хранилища (.md, .markdown, .txt). " +
      "Регистр не важен. Возвращает путь, номер строки и текст строки. " +
      "Потом читай нужное место через read_note с startLine и endLine.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Что искать, без регулярных выражений" },
        path: { type: "string", description: "Необязательная папка или префикс пути, где искать" },
      },
      required: ["query"],
    },
  },
},
```

### 5.2 `read_note`

В `properties` добавить:

```ts
startLine: { type: "number", description: "Необязательный номер первой строки с единицы. Вместе с endLine читает только эти строки." },
endLine: { type: "number", description: "Необязательный номер последней строки включительно. Без startLine считается с первой." },
```

`description` инструмента дополнить: «Можно читать по кускам через offset или
по диапазону строк startLine/endLine.»

### 5.3 Матрица режимов

В `MODE_NAMES` добавить `"search_vault"` в каждый из наборов:
`chat`, `write`, `delete` и `all` (в `all` он попадает автоматически через
`TOOLS.map`, но перечислить явно не нужно — проверить, что `TOOLS` содержит
инструмент).

### 5.4 Подсказки

В `modeRules` для `write` и `all` добавить строку:
«Ищи по хранилищу через search_vault, затем читай нужный диапазон строк
через read_note (startLine, endLine), а не всю заметку целиком.»
В `chat` и `delete` можно аналогично: «Для поиска по хранилищу используй
search_vault.» В `systemPrompt` описание `read_note` про offset дополнить
фразой про `startLine`/`endLine`.

## 6. `sliceLines` в `src/note-text.ts`

```ts
export const LINE_RANGE_LIMIT = 1000;

export function sliceLines(text: string, startLine?: number, endLine?: number): string;
```

Требования:

- `startLine` и `endLine` — необязательные целые числа. Если оба не заданы —
  вернуть весь текст как есть (вызывающий код в этом случае использует
  `sliceNote`).
- Если задан только `startLine` — читать с неё до
  `min(всего строк, startLine + LINE_RANGE_LIMIT - 1)`.
- Если задан только `endLine` — читать с 1 до `endLine`.
- Валидация:
  - не целое или `< 1` → `throw new Error("строка должна быть целым числом от 1")`
    (для `startLine` текст «startLine должен быть целым числом от 1», для
    `endLine` — «endLine должен быть целым числом от 1»; главное —
    единообразно и по-русски);
  - `endLine < startLine` → `throw new Error("endLine меньше startLine")`;
  - `startLine` больше числа строк → `throw new Error("строка " + startLine + " за концом заметки (" + total + " строк)")`;
  - `endLine` больше числа строк — ограничить последней строкой без ошибки
    (удобно модели).
- Число строк: `text.length === 0` → 0. Иначе `const lines = text.split("\n")`;
  если файл заканчивается переводом строки, последний пустой элемент считать
  строкой? Договоримся: `split("\n")` как есть, пустая заметка — 0 строк.
  Это надо покрыть тестом и описать в SPEC.
- Диапазон длиннее `LINE_RANGE_LIMIT` строк → `throw new Error("не больше " + LINE_RANGE_LIMIT + " строк за раз")`.
- Формат ответа: первая строка-заголовок
  `"строки " + from + "-" + to + " из " + total + "\n"` и затем
  `lines.slice(from - 1, to).join("\n")`.
  Заголовок всегда присутствует при чтении по строкам (в отличие от
  `sliceNote`, где для короткой заметки его нет), потому что модель должна
  понимать номера строк. Это зафиксировать в SPEC.
- `offset` в `read_note` и `startLine`/`endLine` одновременно:
  в `vault.ts` при наличии любого из `startLine`/`endLine` вызвать
  `sliceLines`, иначе существующий `sliceNote(text, noteOffset(args))`.
  Если передан и `offset`, и `startLine` — `throw new Error("offset и startLine вместе не указываются")`.

## 7. `VaultFs` и `dispatchTool` (`src/vault.ts`)

### 7.1 Новый метод интерфейса

В `VaultFs` добавить:

```ts
/** Пути всех файлов хранилища (без папок). */
files(): Promise<string[]>;
```

В `src/main.ts` в `vaultFs()` реализовать:

```ts
async files() {
  return app.vault.getFiles().map((file) => file.path);
},
```

### 7.2 `search_vault` в `dispatchTool`

Добавить ветку до `throw new Error("неизвестный инструмент ...")`:

```ts
if (name === "search_vault") {
  return { text: await vaultSearch(fs, args) };
}
```

Локальная функция `vaultSearch`:

```ts
async function vaultSearch(fs: VaultFs, args: Record<string, unknown>): Promise<string> {
  const { query, path } = searchArgs(args);
  const files = (await fs.files())
    .filter((file) => searchablePath(file, path))
    .sort((a, b) => a.localeCompare(b));
  const hits: SearchHit[] = [];
  let truncated = false;
  for (const file of files) {
    let text: string;
    try {
      text = await fs.read(file);
    } catch {
      continue; // нечитаемый файл не роняет весь поиск
    }
    const found = searchInText(file, text, query, SEARCH_MATCH_LIMIT - hits.length);
    hits.push(...found.hits);
    if (found.truncated || hits.length >= SEARCH_MATCH_LIMIT) {
      truncated = true;
      break;
    }
  }
  const formatted = formatSearchHits(query, { hits, truncated });
  return formatted;
}
```

- `searchablePath(file, prefix)`: сигнатуру в `src/search.ts` сделать с
  необязательным вторым аргументом `prefix = ""` (поправить п. 4.2).
- Если `path` задан, а папки нет — не ошибка, просто «ничего не найдено».
- Если `fs.files()` вернул пустой список — «ничего не найдено: query».
- Файлы сортируются по пути, чтобы выдача была детерминированной.
- При превышении `SEARCH_MATCH_LIMIT` в последнем `searchInText` передать
  оставшийся лимит; если он стал `<= 0` — выйти до чтения следующего файла.

### 7.3 Аргументы `read_note`

В ветке `read_note`:

```ts
const raw = str(args, "path");
const path = await resolvePath(fs, raw);
const text = await fs.read(path);
const hasStart = hasOwn(args, "startLine") && args.startLine !== undefined;
const hasEnd = hasOwn(args, "endLine") && args.endLine !== undefined;
if (hasStart || hasEnd) {
  const hasOffset = hasOwn(args, "offset") && args.offset !== undefined;
  if (hasOffset) throw new Error("offset и startLine вместе не указываются");
  return { text: sliceLines(text, hasStart ? args.startLine : undefined, hasEnd ? args.endLine : undefined) };
}
return { text: sliceNote(text, noteOffset(args)) };
```

Проверку типов `startLine`/`endLine` делает `sliceLines` (принимает
`unknown` или проверяет до вызова — чтобы TypeScript был доволен, удобнее
сделать в `sliceLines` параметры `number | undefined` и проверять в
`vault.ts` отдельной функцией `lineNumber(args, key): number | undefined`,
которая при неверном типе кидает `new Error(key + " должен быть целым числом от 1")`).
Выбрать один вариант и не дублировать проверку.

## 8. Тесты

### 8.1 `src/search.test.ts`

1. `searchArgs`: пустой/пробельный query, не строка, длиннее 200; path не
   строка; path с ведущими/хвостовыми `/` нормализуется; `.obsidian`
   отклоняется.
2. `searchablePath`: md/markdown/txt проходят, `.MD` проходит; png/pdf/json
   нет; файл без расширения нет; `.obsidian/foo.md`, `.hidden/a.md`,
   `a/.git/b.md` нет; префикс `folder` совпадает с `folder/a.md`, но не с
   `folder2/a.md`; пустой префикс — все.
3. `searchInText`: находит несколько вхождений в разных строках с верными
   номерами; регистр не важен (кириллица и латиница); сжимает пробелы;
   обрезает длинную строку до 200 символов с `…`; срабатывает лимит
   совпадений и `truncated: true`.
4. `formatSearchHits`: пустая выдача → «ничего не найдено: …»; формат
   `путь:строка: текст`; лимит 6000 символов обрезает и добавляет пометку;
   одна огромная строка не даёт пустой ответ.
5. `dispatchTool`: фейковый `VaultFs` с `files()` и `read()`; поиск находит
   совпадения, пропускает `.obsidian` и картинки, сортирует; если один файл
   бросает при чтении — поиск продолжается по остальным; вызов в каждом
   режиме не блокируется `assertModeTool` (проверить `MODE_NAMES` в
   `agent.test.ts`).

### 8.2 `src/note-text.test.ts`

- `sliceLines`: только startLine; только endLine; оба; endLine больше
  числа строк; startLine за концом; endLine < startLine; не целое/0/строка;
  диапазон больше 1000 строк; пустая заметка; заголовок «строки a-b из N»;
  текст с завершающим `\n`.

### 8.3 `src/agent.test.ts`

- `toolsForMode` включает `search_vault` во всех режимах.
- `dispatchTool` для `read_note`: `startLine`/`endLine` работает, `offset`
  вместе с `startLine` даёт ошибку, старый вызов с `offset` не изменился.

## 9. SPEC и README

В `SPEC.md`:

- §3 таблица модулей: добавить `src/search.ts`.
- §5: подсказки цикла не меняются; описание новых аргументов.
- §6: добавить строку `search_vault` во все четыре колонки матрицы (`+`).
- §6.1: новые фразы в `modeRules`/`systemPrompt`.
- §7: новый подраздел `search_vault(query, path?)` с контрактом из п. 2 и 4;
  в `read_note` описать `startLine`/`endLine`, формат заголовка, лимит 1000
  строк, запрет сочетания с `offset`.
- §13: упомянуть, что поиск читает только `.md/.markdown/.txt` и пропускает
  скрытые пути.
- §16.3: ссылка на план / отметка о реализации.
- В `README.md`: строка в перечень умений — «искать по заметкам и читать
  нужные строки».

## 10. Критерии готовности

- [ ] `npm test` и `npm run build` проходят.
- [ ] В каждом режиме модели доступен `search_vault`, он не падает на
      пустом хранилище, `.obsidian`, бинарных и скрытых файлах.
- [ ] Выдача ограничена 50 совпадениями и ~6000 символами, номера строк
      совпадают с реальными (проверить вручную на заметке с 5 строками).
- [ ] `read_note` по `[[заметка]]` с `startLine`/`endLine` возвращает
      только диапазон и заголовок с номерами.
- [ ] Старые вызовы `read_note` с `offset` и без него работают как раньше.
- [ ] Обновлены матрица режимов, `SPEC.md`, `README.md`.
