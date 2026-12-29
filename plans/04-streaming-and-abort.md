# План 04. Потоковый ответ и отмена HTTP-запроса

## 1. Проблема

Сейчас:

- В запросе всегда `stream: true`, но `requestUrl`/`CapacitorHttp` отдают
  тело только целиком; `readTurnText` разбирает SSE после получения всего
  ответа. Пользователь видит ответ только в конце.
- Кнопка «стоп» только выставляет `stop = true`, а `watchStop` опрашивает
  флаг каждые 50 мс. Сам HTTP-запрос продолжает идти и тарифицироваться.

Нужно:

1. Разбирать SSE по мере поступления чанков и показывать черновик ответа в
   панели чата.
2. Отменять HTTP-запрос через `AbortController`, когда транспорт это
   позволяет; там, где нельзя (fallback на `requestUrl`/CapacitorHttp),
   сохранить старую отмену ожидания опросом.

ВАЖНО: полноценный стриминг и отмена возможны только через `fetch` +
`ReadableStream`. `requestUrl` из Obsidian API и `CapacitorHttp` не умеют
отдавать чанки и отменяться. Поэтому `fetch` — основной путь, а старый
`callApi`/`requestUrl` — автоматический fallback. Не ломать поведение на
iPad/desktop, где `fetch` недоступен или заблокирован CORS.

## 2. Затрагиваемые файлы

- `src/agent.ts` — инкрементальный разбор SSE (`TurnReader`) и проброс
  `onDelta` в `post`;
- новый `src/stream.ts` — чтение `fetch`-ответа (SSE или JSON) с колбэками
  `onDelta`/`onActivity`;
- новый `src/stream.test.ts`;
- `src/agent.test.ts` — тесты `TurnReader`/`onDelta`;
- `src/main.ts` — `fetch`-транспорт, `AbortController`, таймаут простоя,
  черновик (`draft`), остановка, fallback;
- `src/main.ts` (`AgentView`) — отрисовка черновика и кнопка «стоп»;
- `SPEC.md` (§2, §4.4, §5, §12.1, §13, §15, §16) и `README.md`.

## 3. Инкрементальный разбор SSE (`src/agent.ts`)

### 3.1 Класс `TurnReader`

Сейчас вся логика разбора SSE находится в `readEventStream(text)`
(`src/agent.ts`, строки ~348–394). Нужно вынести её в класс, чтобы тот же
код работал и для полного текста, и для чанков:

```ts
export class TurnReader {
  constructor(onDelta?: (text: string) => void);

  /** Добавить очередной кусок текста ответа (может обрываться посреди строки). */
  feed(chunk: string): void;

  /** Завершить поток: обработать остаток строки и вернуть собранный ответ. */
  finish(): AssistantTurn;
}
```

Правила (повторить существующее поведение `readEventStream` один в один,
это важно для тестов):

- Внутри хранится буфер незавершённой строки. `feed()` дописывает `chunk`,
  режет по `\n`; последний фрагмент без `\n` остаётся в буфере до
  следующего `feed()` или `finish()`.
- Для каждой полной строки убрать хвостовой `\r`.
- Обрабатывать только строки, начинающиеся с `data:`. Строки комментариев
  (`: ping`), `event:`, пустые строки и прочие игнорировать как сейчас
  (сейчас `if (!line.startsWith("data:")) continue;`).
- `payload = line.slice(5).trim()`. Пустой payload → ошибка
  `"в ответе нет сообщения"` (как сейчас).
- `payload === "[DONE]"` → установить флаг `done = true`; дальнейшие строки
  и чанки игнорировать (но `feed()` не должен падать).
- `JSON.parse(payload)`; ошибка → `"в ответе нет сообщения"`.
- Событие `error` → `throw new Error(streamError(row.error))`, как сейчас.
- `usage` обновляется через `readUsagePart` с максимумом отдельно для
  prompt/completion (как сейчас).
- `choices`: пустой массив — пропустить; не массив/не объект — ошибка.
  Первый вариант; `finish_reason`; `delta.content` — строка: добавить к
  накопленному `content` и **сразу** вызвать `onDelta?.(delta.content)`,
  если строка непустая. `delta.tool_calls` — существующий
  `appendToolDeltas`.
- `sawChoice` выставляется при непустом `choices`.
- `finish()`:
  - если в буфере осталась непустая строка — обработать её как полную;
  - если `!sawChoice` → `throw new Error("в ответе нет сообщения")`;
  - собрать и вернуть `AssistantTurn` полностью как сейчас
    (`content`, `tool_calls` отсортированы по `index`, `finishReason`,
    `usage`).
- Если повторно вызвать `feed()` после `finish()` — ошибка
  `"поток уже завершён"` (не обязательно, но лучше явно).

`readEventStream(text)` переписать через `TurnReader`:

```ts
function readEventStream(text: string): AssistantTurn {
  const reader = new TurnReader();
  reader.feed(text);
  return reader.finish();
}
```

`readTurnText(text)` оставить: `trim()`, пусто → «в ответе нет сообщения»,
начинается с `{` → `readTurn(JSON.parse(...))`, иначе `readEventStream(body)`.
Так сохраняются все существующие тесты.

### 3.2 `runAgent` и `onDelta`

- В типе входа `runAgent` добавить:
  ```ts
  onDelta?: (text: string) => void;
  post: (messages: ChatMessage[], onDelta?: (text: string) => void) => Promise<AssistantTurn>;
  ```
- В шаге 1 цикла вызов: `const turn = await watchStop(input.post(messages, input.onDelta), input.shouldStop);`
  (вызов `post` с одним аргументом остаётся валидным для существующих
  тестов).
- `onDelta` не влияет на историю: в `messages` попадает только итоговый
  `AssistantTurn` после завершения шага.
- При ошибке/стопе частичный текст не сохраняется.

## 4. `src/stream.ts` — чтение `fetch`-ответа

```ts
import { readTurnText, TurnReader, type AssistantTurn } from "./agent.ts";

export interface FetchTurnOptions {
  onDelta?: (text: string) => void;
  /** Вызывается на каждый полученный кусок тела (для сброса таймаута простоя). */
  onActivity?: () => void;
}

/**
 * Читает тело fetch-ответа: SSE инкрементально или JSON целиком.
 * Бросает обычные Error с русским текстом; ошибки сети/отмены пробрасывает.
 */
export async function readFetchTurn(res: Response, options?: FetchTurnOptions): Promise<AssistantTurn>;
```

Алгоритм:

1. `const type = (res.headers.get("content-type") ?? "").toLowerCase();`
   `const jsonMode = type.indexOf("application/json") >= 0;`
2. Если `!res.body` или `typeof res.body.getReader !== "function"` — прочитать
   `await res.text()` и вернуть `readTurnText(text)` (дельты не приходят).
3. Иначе читать через `res.body.getReader()` и `TextDecoder("utf-8")`
   с `decode(chunk, { stream: true })`.
4. Если `jsonMode` — копить сырой текст в строку, по окончании вызвать
   `onActivity` и вернуть `readTurnText(raw)` (или `readTurnText(raw + decoder.decode())`).
5. Если не `jsonMode`:
   - нужен «подглядывающий» режим для серверов, которые игнорируют
     `stream: true` и вернули обычный JSON с `content-type: text/plain`:
     копить первые чанки в `raw`, пока в `raw.trim()` не появится первый
     непробельный символ;
   - если первый непробельный символ `{` — переключиться в `jsonMode`:
     дальше просто копить `raw`, дельты не слать, в конце
     `readTurnText(raw)`;
   - иначе переключиться в SSE-режим: создать `new TurnReader(options?.onDelta)`,
     скормить ему накопленный `raw`, затем `feed()` следующие куски;
   - по окончании цикла вызвать `decoder.decode()` (добить UTF-8) и
     скормить в reader (в JSON-режиме — дописать к `raw`);
   - для SSE вернуть `reader.finish()`, для JSON — `readTurnText(raw)`.
6. На каждом прочитанном чанке (до разбора) вызывать `options?.onActivity?.()`.
7. `reader.releaseLock()` в `finally` не обязателен, но аккуратно закрыть
   при ошибке (`try { ... } finally { ... }`).
8. Ошибки `reader.read()` (в том числе `AbortError` от `AbortController`) не
   заворачивать — пусть уходят наверх, `main.ts` их классифицирует.

Важно: `Response`, `ReadableStream`, `TextDecoder` есть в Obsidian и
современном Node. В тестах Node 22 это глобальные объекты; не импортировать
`node:`-модули в `src/stream.ts` (он собирается в браузерный бандл).

## 5. Транспорт и отмена в `src/main.ts`

### 5.1 Поля плагина

В `AgentPlugin` добавить:

```ts
draft = "";                                                      // текст текущего потокового ответа
private draftTimer: ReturnType<typeof setTimeout> | null = null;
private abortController: AbortController | null = null;
private streamFetchDisabled = false;                            // fetch уже падал на этом запросе
private streamTimedOut = false;
```

### 5.2 Метод `post` и `postStream`

Текущий `private async post(provider, model, messages, tools)` отправляет
POST через `callApi` и разбирает `readTurnText(res.text)`. Нужно:

```ts
private async post(
  provider: Provider,
  model: string,
  messages: ChatMessage[],
  tools: ReturnType<typeof visibleTools>,
  onDelta?: (text: string) => void,
): Promise<AssistantTurn> {
  if (typeof fetch !== "function" || this.streamFetchDisabled) {
    return this.postFallback(provider, model, messages, tools);
  }
  try {
    return await this.postFetch(provider, model, messages, tools, onDelta);
  } catch (err) {
    // Отмену пользователем и таймаут не подменяем fallback-запросом.
    if (this.isAbortError(err) || this.streamTimedOut || this.stop) throw this.normalizeStreamError(err);
    // fetch заблокирован CORS/недоступен: один раз переключаемся на requestUrl.
    if (err instanceof TypeError || this.isNetworkFetchError(err)) {
      this.streamFetchDisabled = true;
      return this.postFallback(provider, model, messages, tools);
    }
    throw err;
  }
}
```

Как определить «fetch не работает из-за CORS/сети»: итоговое правило (после
ревью) — fallback делает только сетевой сбой самого вызова `fetch` до
получения ответа (оборачивается в `FetchNetworkError`, `src/stream.ts`):
ошибки HTTP-ответа (`ModelHttpError`), отмены, таймауты, разбора, ошибки
провайдера и обрыв соединения на теле ответа запрос не повторяют — иначе
провайдерская ошибка маскировалась бы повтором, а запрос мог уйти дважды
и тарифицироваться. Обрыв соединения на теле показывает ошибку с
предложением повторить запрос вручную. Таймаут при `fetch` — простой:
стартует после получения заголовков ответа и сбрасывается на каждый чанк
тела; состояние таймаута и отмены живёт в замыкании конкретного
`postFetch`, поздние дельты отменённого запроса отбрасываются.

Повторы транзиентных сбоев (релиз 0.1.67) правил выше не отменяют:
fallback по-прежнему делает только `FetchNetworkError` вызова `fetch`, а
обрыв принятого (2xx) ответа после первого байта не повторяется никогда —
запрос мог уже исполниться и тарифицироваться. Отдельно внутри шага
повторяются HTTP 429/502/503/504 и сетевой сбой fallback-транспорта, когда
ответ не получен вовсе; правила — `plans/05-provider-compat.md` §4.4.

`postFallback` — прежний код:

```ts
private async postFallback(...) {
  const res = await this.callApi(provider, {
    url: chatCompletionsUrl(provider),
    method: "POST",
    headers: requestHeaders(provider, true),
    body: JSON.stringify({ model, messages, tools, stream: true, stream_options: { include_usage: true } }),
  });
  if (res.status < 200 || res.status >= 300) throw new ModelHttpError(...);
  return readTurnText(res.text);
}
```

Тело запроса собирать одной функцией. Если план 05 уже сделан — использовать
`chatRequestBody(provider, model, messages, tools, { stream: true })` и
`chatRequestBody(..., { stream: false })` для fallback JSON; если нет —
пока оставить `JSON.stringify(...)` как выше. Формат тела на этом плане не
менять.

`postFetch`:

```ts
private async postFetch(provider, model, messages, tools, onDelta): Promise<AssistantTurn> {
  const controller = new AbortController();
  this.abortController = controller;
  this.streamTimedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const seconds = provider.timeout;
  const resetTimer = () => {
    if (seconds === undefined) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      this.streamTimedOut = true;
      controller.abort();
    }, seconds * 1000);
  };
  resetTimer();
  try {
    const res = await fetch(chatCompletionsUrl(provider), {
      method: "POST",
      headers: requestHeaders(provider, true),
      body: JSON.stringify({ model, messages, tools, stream: true, stream_options: { include_usage: true } }),
      signal: controller.signal,
    });
    if (res.status < 200 || res.status >= 300) {
      const text = await res.text().catch(() => "");
      const body = text.slice(0, 500);
      throw new ModelHttpError("модель ответила " + res.status + (body ? ": " + body : ""));
    }
    return await readFetchTurn(res, {
      onDelta,
      onActivity: resetTimer,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (this.abortController === controller) this.abortController = null;
  }
}
```

`normalizeStreamError(err)`:

- если `this.streamTimedOut` → `new Error("таймаут " + seconds + " с")`
  (передать `seconds` или текст из `postFetch`, например поле
  `streamTimeoutText`);
- если `this.stop` или `err.name === "AbortError"` → `new Error("остановлено")`;
- иначе вернуть как есть.

Про таймаут: для `fetch` таймер сбрасывается на каждый чанк (ожидание
следующих данных), как обещает описание настройки. Для fallback
(`callApi`/`withDeadline`) остаётся прежний общий дедлайн — не менять.

### 5.3 Остановка

- В `AgentPlugin` добавить:
  ```ts
  abortActive() {
    this.abortController?.abort();
  }
  ```
  (можно также `this.abortController = null` внутри `abortActive` не делать —
  `postFetch` сам обнулит в `finally`).
- В `AgentView.onSend()`, ветка «во время работы»:
  ```ts
  this.plugin.stop = true;
  this.plugin.requestId += 1;
  this.plugin.abortActive();
  ```
  `watchStop` в `runAgent` остаётся как страховка для fallback-транспорта и
  для инструментов.

### 5.4 Черновик ответа (`draft`)

- В `ask()` перед `runAgent`:
  ```ts
  this.draft = "";
  this.streamFetchDisabled = false;
  this.streamTimedOut = false;
  ```
- `post`-обёртка в `ask()`:
  ```ts
  post: async (batch, onDelta) => {
    this.draft = "";
    this.paint();
    const turn = await this.post(provider, model, batch, tools, (text) => {
      this.appendDraft(text);
    });
    if (requestId !== this.requestId || this.stop) throw new Error("остановлено");
    if (turn.usage !== null) session.contextUsed = nextContextUsed(turn.usage);
    if (turn.tool_calls && turn.tool_calls.length > 0) {
      this.draft = "";
    }
    this.paint();
    return turn;
  },
  ```
  (второй параметр `onDelta` из `runAgent` не обязателен использовать
  напрямую — можно передать его в `this.post`, как выше; главное — не
  потерять `onDelta`, если он пришёл.)
- Методы в `AgentPlugin`:
  ```ts
  appendDraft(delta: string) {
    if (!delta) return;
    this.draft += delta;
    if (this.draftTimer !== null) return;
    this.draftTimer = setTimeout(() => {
      this.draftTimer = null;
      this.paint();
    }, 50);
  }

  clearDraft() {
    if (this.draftTimer !== null) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
    this.draft = "";
  }
  ```
- В `finally` блока `ask()` (и после ошибок/стопа) вызывать `this.clearDraft()`
  до `paint()`. После успешного завершения в `assistant`-строку кладётся
  полный текст из истории, черновик уже очищен.
- При первом же шаге с `tool_calls` черновик очищается (текст-преамбула
  перед вызовом инструмента в UI отдельной строкой не показывается, как и
  раньше).

### 5.5 Отрисовка черновика в `AgentView.paint()`

После цикла по `session.lines` и **до** спиннера:

```ts
if (this.plugin.draft) {
  const entry = this.logEl.createDiv({ cls: "agent-entry" });
  entry.createDiv({ cls: "agent-line agent-assistant agent-draft", text: this.plugin.draft });
}
```

- Черновик рисуется простым текстом (без `MarkdownRenderer`), чтобы не
  перерисовывать Markdown на каждый чанк. После завершения он заменяется
  обычной assistant-строкой с Markdown.
- В `styles.css` при желании добавить `.agent-draft { white-space: pre-wrap; }`
  (если у `.agent-line` уже есть переносы — не обязательно).
- Автоскролл уже делается в `paint()`.
- Если `paint()` вызывается из таймера черновика, он полностью
  перерисовывает лог — при больших чатах это может быть тяжело. Это
  приемлемо для плана; при желании можно оптимизировать позже, но не
  усложнять сейчас.

### 5.6 Совместимость с iPad

- На iPad в Obsidian `fetch` может быть недоступен или упираться в CORS.
  Тогда первый же POST упадёт сетевой ошибкой → `streamFetchDisabled = true`
  → все последующие шаги этого запроса идут через `requestUrl`/CapacitorHttp
  без стриминга, как раньше, с отменой через `watchStop`.
- На следующем вопросе `streamFetchDisabled` сбрасывается в `false` и снова
  пробуется `fetch` (сеть/CORS могли измениться).
- Отмена через `AbortController` работает на десктопе и там, где `fetch`
  доступен; на fallback остаётся прежнее поведение. Это явно описать в
  SPEC.

## 6. Тесты

### 6.1 `src/stream.test.ts` (или `agent.test.ts` для `TurnReader`)

1. `TurnReader` на полном SSE-примере даёт тот же `AssistantTurn`, что и
   раньше `readTurnText` (content, tool_calls, finishReason, usage).
2. Разбиение одного и того же SSE-текста на два чанка во **всех** позициях
   (цикл `for (let i = 0; i <= text.length; i++)`) даёт одинаковый результат
   и одинаковую последовательность `onDelta` (куски в сумме равны content).
3. `onDelta` вызывается только для непустых `delta.content`, в порядке
   событий.
4. `[DONE]` прекращает обработку: события после него игнорируются.
5. Событие `error` с непустым `message` даёт эту ошибку; пустое тело,
   пустой `data:`, битый JSON, отсутствие `choices` — «в ответе нет
   сообщения».
6. Tool calls, собранные из нескольких чанков с `index`, сортируются по
   `index`, аргументы склеиваются.
7. `usage` в разных событиях: prompt и completion берутся максимумом.
8. `readFetchTurn`:
   - SSE-ответ, созданный через `new Response(new ReadableStream(...), { headers: { "content-type": "text/event-stream" } })`
     (если глобальный `Response`/`ReadableStream` есть в тестовой среде
     Node 22 — они есть), с разбиением на куски по нескольку байт —
     дельты приходят, итог верный;
   - `content-type: application/json` с телом `{"choices":[...]}` —
     обычный JSON, дельт нет;
   - `content-type: text/plain` с телом, начинающимся с `{` — JSON-режим,
     дельт нет;
   - пустой body (например, `null`) — ошибка «в ответе нет сообщения».
9. Проверить, что существующие тесты разбора SSE в `agent.test.ts`
   проходят без изменений.

### 6.2 `src/agent.test.ts`

- `runAgent` передаёт `onDelta` в `post`: фейковый `post(messages, onDelta)`
  вызывает `onDelta("привет")`, итоговый ответ и история как раньше.
- `onDelta` не попадает в `messages` (история содержит только итоговый
  assistant).

### 6.3 Ручные проверки (описать в SPEC §15)

- На десктопе с обычным провайдером: длинный ответ появляется по мере
  генерации, после завершения заменяется отрендеренным Markdown;
  кнопка «стоп» во время генерации сразу прекращает запись и запрос
  (в DevTools видно, что запрос отменён).
- При обрыве сети/CORS: запрос уходит через fallback, ответ появляется
  целиком, стоп работает через опрос (как раньше).
- Таймаут провайдера (например, 5 с) при молчащем потоке даёт ошибку
  «таймаут 5 с», а не бесконечное ожидание.

## 7. SPEC и README

В `SPEC.md`:

- §2: добавить, что запрос к модели на десктопе/где доступен `fetch` идёт
  через `fetch` + `ReadableStream` с `AbortController`; при сетевой
  ошибке/CORS — fallback на прежний `callApi`; таймаут при `fetch` —
  простой на каждый чанк, при fallback — общий `withDeadline`;
  `AbortController` отменяет запрос, `watchStop` остаётся для fallback и
  инструментов.
- §4.4: SSE разбирается инкрементально через `TurnReader`, промежуточный
  текст рисуется черновиком, в историю не попадает.
- §5: `post` получает `onDelta`; при ошибке/стопе частичный черновик
  очищается; при наличии `tool_calls` черновик сбрасывается; `watchStop`
  остаётся, но при `fetch` стоп дополнительно вызывает `abort()`.
- §12.1: во время работы показывается черновик простым текстом, после
  завершения — обычная assistant-строка; кнопка «стоп» вызывает
  `abortActive()`.
- §13: убрать/уточнить риск «стоп не отменяет HTTP» — на fallback остаётся.
- §15: обновить критерий «Стоп при ожидании» (при `fetch` запрос
  отменяется; при fallback — как раньше) и добавить проверку стриминга.
- §16.4: ссылка на план / отметка о реализации.

В `README.md`: в разделе про чат добавить, что ответ появляется по мере
генерации (там, где устройство это позволяет), а «Стоп» сразу прерывает
запрос.

## 8. Критерии готовности

- [x] `npm test` и `npm run build` проходят.
- [x] `TurnReader` разбирает SSE, разбитый на произвольные куски, без
      потери символов, включая многобайтовую кириллицу.
- [x] При доступном `fetch` текст ответа виден во время генерации, а
      «стоп» прерывает HTTP-запрос (AbortError).
- [x] При недоступном `fetch` работает fallback без стриминга, без
      регрессий существующих тестов.
- [x] После завершения/ошибки/стопа черновик не остаётся на экране и не
      попадает в `history`.
- [x] Обновлены `SPEC.md` и `README.md`.
