# План 05. Совместимость с провайдерами и параметры генерации

## 1. Проблема

1. В каждом запросе жёстко отправляется
   `{ model, messages, tools, stream: true, stream_options: { include_usage: true } }`.
   Часть OpenAI-совместимых серверов (локальные, некоторые прокси) отвечает
   `400`/`422` на `stream_options` или на `stream: true`. Сейчас это
   показывается как ошибка, и чат не работает.
2. Нет возможности задать параметры генерации: температуру, лимит токенов
   ответа, усилие рассуждения (reasoning effort). Модели с рассуждениями
   требуют последний параметр, а локальные модели часто — температуру и
   `max_tokens`.

Нужно:

1. Один чистый построитель тела запроса (`chatRequestBody`) с полями
   `temperature`, `max_tokens`, `reasoning_effort` по настройкам провайдера.
2. Каскад fallback при `400`/`422`: убрать `stream_options`, затем убрать
   `stream: true` (обычный JSON-ответ). Максимум два повтора.
3. Поля настроек провайдера: `temperature`, `maxTokens`, `reasoningEffort`.

## 2. Данные: `Provider` и настройки

### 2.1 `src/settings.ts`

В `Provider` добавить необязательные поля:

```ts
export type ReasoningEffort = "low" | "medium" | "high";

export interface Provider {
  id: string;
  name: string;
  base: string;
  key: string;
  model: string;
  modelsBase?: string;
  preset?: string;
  timeout?: number;
  /** Температура 0..2. Нет поля — не отправлять. */
  temperature?: number;
  /** Лимит токенов ответа, целое 1..1000000. Нет поля — не отправлять. */
  maxTokens?: number;
  /** Усилие рассуждения. Нет поля — не отправлять. */
  reasoningEffort?: ReasoningEffort;
}
```

Правила чтения в `readProvider(item)` (`settingsFromSaved`):

- `temperature`: если поле отсутствует или `undefined` — не задавать.
  Иначе должно быть числом (`typeof === "number"`), конечным
  (`Number.isFinite`), от `0` до `2` включительно; иначе
  `throw new Error("температура провайдера повреждена")`.
- `maxTokens`: если отсутствует/`undefined` — не задавать. Иначе целое
  число от `1` до `1_000_000`; иначе
  `throw new Error("лимит токенов провайдера повреждён")`.
- `reasoningEffort`: если отсутствует/`undefined` — не задавать. Иначе
  строка `"low" | "medium" | "high"`; иначе
  `throw new Error("усилие рассуждения повреждено")`.
- `providerFromPreset` эти поля не выставляет (остаются `undefined`).
- Старые `data.json` без полей читаются без ошибок.

### 2.2 UI настроек (`AgentSettingTab.providerFields`, `src/main.ts`)

После поля «Таймаут, секунды» добавить три настройки:

1. **«Температура»**
   - Описание: «От 0 до 2. Пусто — провайдер решает сам».
   - `addText`, placeholder `"например 0.7"`, значение
     `provider.temperature === undefined ? "" : String(provider.temperature)`.
   - `onChange`: `raw = value.trim()`; если `raw === ""` — `delete provider.temperature`, `await saveSettings()`, `paint()`, выход.
     Иначе `n = Number(raw)`; если `!Number.isFinite(n) || n < 0 || n > 2` —
     `new Notice("температура: число от 0 до 2")`, не сохранять. Иначе
     `provider.temperature = n`, сохранить, `paint()`.
2. **«Лимит токенов ответа»**
   - Описание: «Целое от 1 до 1000000. Пусто — без поля `max_tokens`».
   - `addText`, placeholder `"например 4096"`.
   - `onChange`: пусто → `delete provider.maxTokens`; иначе
     `n = Number(raw)`, проверить `Number.isInteger(n) && n >= 1 && n <= 1_000_000`,
     иначе `new Notice("лимит токенов: целое от 1 до 1000000")`; сохранить.
3. **«Усилие рассуждения»**
   - `addDropdown`: опции `""` («не задавать»), `"low"` («low»),
     `"medium"` («medium»), `"high"` («high»). Значение
     `provider.reasoningEffort ?? ""`.
   - `onChange`: пусто → `delete provider.reasoningEffort`; иначе проверить
     одним из допустимых значений и записать; сохранить, `paint()`.

Поле «Лимит токенов» намеренно называется `maxTokens`, а в запросе уходит
как `max_tokens` (стандартное имя OpenAI-совместимых API). Не использовать
`max_completion_tokens`.

## 3. Построитель тела запроса: новый `src/request.ts`

Чистый модуль без Obsidian.

```ts
import type { ChatMessage } from "./agent.ts";
import type { Provider } from "./settings.ts";

export interface ChatRequestOptions {
  /** По умолчанию true. */
  stream?: boolean;
  /** По умолчанию true. */
  includeUsage?: boolean;
  /** По умолчанию true. */
  includeTools?: boolean;
}

export function chatRequestBody(
  provider: Provider,
  model: string,
  messages: ChatMessage[],
  tools: unknown[] | undefined,
  options?: ChatRequestOptions,
): Record<string, unknown>;
```

Собирает объект строго в таком порядке (порядок ключей не важен для JSON,
но детерминированность удобна для тестов):

1. `model` — переданная строка `model` (не `provider.model`, вызывающий
   код передаёт уже выбранную модель).
2. `messages`.
3. `temperature` — только если `provider.temperature !== undefined`.
4. `max_tokens` — только если `provider.maxTokens !== undefined`.
5. `reasoning_effort` — только если `provider.reasoningEffort !== undefined`.
6. `tools` — только если `options?.includeTools !== false` и
   `Array.isArray(tools)` и `tools.length > 0`. Пустой массив `tools` не
   отправлять (некоторые провайдеры отвергают `"tools": []`). Сейчас
   `visibleTools` может вернуть пустой список только теоретически; проверить
   тестом.
7. `stream` — `options?.stream !== false` (по умолчанию `true`).
8. `stream_options: { include_usage: true }` — только если `stream !== false`
   и `options?.includeUsage !== false`.

Нельзя включать `undefined`-поля в JSON.stringify-результат — проверять
наличием, а не полагаться на `JSON.stringify` (он выкидывает `undefined`,
но тесты на объект должны видеть отсутствие ключа).

Тесты `src/request.test.ts`:

- провайдер без параметров: только `model`, `messages`, `tools`, `stream`,
  `stream_options`;
- с `temperature: 0` (ноль — валидное значение, не отбрасывать!),
  `maxTokens: 4096`, `reasoningEffort: "high"` — все три поля на месте;
- `stream: false` — нет `stream`-флага? Нет: `stream: false` присутствует,
  а `stream_options` отсутствует. (По умолчанию `stream: true`.)
- `includeUsage: false` — `stream: true`, без `stream_options`;
- `includeTools: false` или `tools: undefined` или `tools: []` — ключа
  `tools` нет; непустой массив — есть;
- входные `provider`/`messages` не мутированы.

## 4. Fallback для `stream_options`/`stream` в `src/main.ts`

### 4.1 Каскад

Сейчас `post` (`src/main.ts`, около строки 291) делает один запрос и
разбирает ответ. Заменить на каскад из шагов:

| Шаг | Тело | Условие перехода к следующему |
|---|---|---|
| 1 | `stream: true`, `stream_options` включены | ответ `400` или `422` |
| 2 | `stream: true`, без `stream_options` | ответ `400` или `422` |
| 3 | `stream: false` (обычный JSON) | ошибка показывается пользователю |

Правила:

- Повторять только на HTTP-статусы `400` и `422` (не на 401/403/404/429/5xx
  и не на сетевые ошибки/таймаут/стоп). С релиза 0.1.67 это правило
  означает «только эти статусы сдвигают шаг каскада»: 429/502/503/504
  повторяются внутри шага отдельным механизмом (§4.4).
- Максимум 2 повтора (всего 3 запроса). Следующий запрос отправляется с
  тем же `messages`/`tools`, меняется только `stream`/`stream_options`.
- Тело каждого шага собирать через `chatRequestBody(provider, model,
  messages, tools, { stream, includeUsage })`:
  - шаг 1: `{ stream: true, includeUsage: true }`;
  - шаг 2: `{ stream: true, includeUsage: false }`;
  - шаг 3: `{ stream: false }`.
- Ошибка показывается та, что пришла с **последнего** шага (если все три
  вернули 400/422) — в формате «модель ответила NNN: …» (до 500 символов
  тела), как сейчас.
- Если первый шаг вернул 2xx — повторов нет.
- Если первый шаг вернул 401 — повторов нет, ошибка сразу пользователю.
- Fallback не должен дублировать сообщения в `session.history`/UI:
  запросы к модели не пишутся в чат, только итоговая ошибка через обычный
  `catch` в `ask()`.

### 4.2 Интеграция с планом 04 (стриминг)

Если план 04 уже реализован, каскад живёт в `post`/`postFetch`/`postFallback`:

- шаг 1 и 2 идут через `fetch` (если доступен) и `readFetchTurn`;
  - если `fetch` недоступен (CORS/сеть), один раз переключились на fallback
    `requestUrl` — тогда шаги 1/2 тоже через `requestUrl` с тем же телом;
- шаг 3 всегда допустим и через `fetch` (обычный JSON), и через
  `requestUrl`; после шага 3 таймаут — как у соответствующего транспорта
  (см. план 04);
- признак «нужен повтор» определять **до** разбора тела по статусу ответа;
  не пробовать парсить SSE/JSON у ошибки.

Итоговые правила после ревью реализации:

- признак отключённого `fetch` держится локально в `sendModelRequest`
  (`state.fetchDisabled`): сетевой сбой `fetch` на любом шаге отключает
  `fetch` до конца вопроса, и остальные шаги идут через `requestUrl`.
  Снимок `ctx.streamFetchDisabled` для этого не годится — `disableStreamFetch`
  пишет только в состояние плагина;
- перед каждым шагом каскада проверяется остановка (`isStopped` в контексте,
  в `post` — `() => this.stop`): после «стопа» оставшиеся шаги не
  отправляются (на fallback-пути `requestUrl` отмене не подлежит).

Если план 04 ещё не реализован, каскад делается в существующем `post`:
`callApi` возвращает `{status, text}`; при `status === 400 || status === 422`
перейти к следующему шагу; при 2xx — `readTurnText(res.text)`.

Рекомендуется оформить каскад вспомогательной функцией:

```ts
function requestSteps(): Array<{ stream: boolean; includeUsage: boolean }> {
  return [
    { stream: true, includeUsage: true },
    { stream: true, includeUsage: false },
    { stream: false },
  ];
}
```

`requestSteps` можно держать в `src/request.ts` и покрыть тестом (ровно три
шага, последний `stream: false`).

### 4.3 Прочие запросы

- Запрос списка моделей (`GET /models`) не меняется.
- Запрос суммаризации из плана 02 использует `stream: false`; fallback для
  него не нужен (он и так без `stream_options`), но если план 05 уже
  реализован, тело собирать через `chatRequestBody(provider, model,
  messages, undefined, { stream: false })` — важно, чтобы туда не попали
  `tools` (`includeTools: false` или `tools: undefined`).

### 4.4 Повторы транзиентных сбоев (реализовано в релизе 0.1.67)

Каскад 400/422 остался как спроектирован; внутри шага добавлены повторы
транзиентных сбоев (`sendStep`, `src/request.ts`) — отдельный механизм:

- Повторять: HTTP `429` с уважением `Retry-After` (секунды или HTTP-date,
  потолок ожидания 60 с, прошедшая дата — 0; нет заголовка или он
  неразбираемый — экспоненциальный backoff 1 с → 2 с с джиттером ±50%), `502`, `503`,
  `504` и сетевой сбой fallback-транспорта — когда ответ не получен вовсе
  (`callApi` бросил исключение; таймаут `withDeadline` — не он, с 0.1.67 это
  `HttpTimeoutError`, не повторяется). На `fetch`-пути сетевой сбой не
  повторяется, а уходит в fallback (план 04), и повторы дальше идут на
  fallback-транспорте.
- Не повторять: `400`/`401`/`403`/`404`/`422` (`400`/`422` принадлежат
  каскаду), обрыв после получения первого байта принятого (2xx) ответа или
  токена SSE, ошибки разбора ответа, таймауты, «стоп».
- Бюджет: максимум 2 повтора (3 попытки) на шаг транспорта, тело при
  повторе идентичное, повтор не сдвигает каскад, бюджет на следующий шаг
  заново. После исчерпания — ошибка с последней попытки; для `429` в тексте
  дописывается «, повтори через N с» (из `Retry-After` или следующего
  интервала backoff).
- Ожидание прерывается «стопом» (`watchStop` поверх инъектируемого `sleep`):
  ошибка «остановлено», новых попыток нет.
- `Retry-After` на fallback недоступен: `callApi` не возвращает заголовки
  ответа, там всегда backoff.
- `sleep` и `now` инжектируются в контекст запроса (`ModelRequestContext`) —
  тесты не ждут реально.

## 5. Тесты

### 5.1 `src/request.test.ts`

См. п. 3. Плюс тест `requestSteps()`.

### 5.2 `src/settings.test.ts`

- Для каждого из трёх новых полей: отсутствие → поле не задано; валидные
  значения читаются (границы: `temperature` 0 и 2, `maxTokens` 1 и
  1_000_000, все три `reasoningEffort`); битые значения (температура `-0.1`,
  `2.1`, `"0.5"`, `NaN`; `maxTokens` `0`, `1.5`, `"100"`, `1000001`;
  `reasoningEffort` `"max"`, `5`) дают соответствующие русские ошибки.
- Старый провайдер без новых полей читается и не получает их в объекте
  (`assert.equal("temperature" in provider, false)`).

### 5.3 `src/agent.test.ts` / новый `src/main`-тест

Логика запросов в `main.ts` юнит-тестами не покрыта (как и раньше). Если
получится вынести каскад в чистую функцию с внедрённым `send(step) ->
Promise<{status,text}>` и разбором в `src/request.ts` — покрыть тестами:

- 2xx на первом шаге → один вызов;
- 400 на первом, 200 на втором → два вызова, второй без `stream_options`;
- 400 и 422 → третий шаг `stream: false`;
- 401 → один вызов, ошибка «модель ответила 401...»;
- все три 400 → ошибка последнего ответа, три вызова.

### 5.4 Ручная проверка

- В настройках провайдера задать температуру 0, лимит 4096, усилие
  `low`; в DevTools/логе запроса убедиться, что тело содержит
  `temperature: 0`, `max_tokens: 4096`, `reasoning_effort: "low"`.
- Против локального OpenAI-совместимого сервера без поддержки
  `stream_options`: чат работает (второй шаг).
- Против сервера, который не умеет и `stream: true`: чат работает (третий
  шаг, ответ приходит целиком).
- Старый `data.json` открывается, поля пустые.

## 6. SPEC и README

В `SPEC.md`:

- §4.1/4.2: в описании `Provider` и преднастроек — три новых поля и правила
  чтения; преднастройки их не заполняют.
- §5 и §10: описание каскада `400`/`422` (`stream_options` → без него →
  `stream: false`), максимум два повтора, ошибка с последнего шага; тело
  запроса собирается `chatRequestBody`, поля `temperature`, `max_tokens`,
  `reasoning_effort` уходят только если заданы; пустой `tools` не
  отправляется.
- §12.3: три новых поля настроек провайдера.
- §13: уточнить риск совместимости провайдеров (частично закрыт каскадом;
  `max_tokens` vs `max_completion_tokens` и нестандартные поля провайдеров
  остаются вне гарантий).
- §14: тесты `request.test.ts`.
- §16.5: ссылка на план / отметка о реализации.

В `README.md`: в разделе «Настройки» описать три новых поля провайдера и
что при ошибке 400/422 плагин сам повторяет запрос без `stream_options`, а
затем без потокового режима.

## 7. Критерии готовности

- [ ] `npm test` и `npm run build` проходят; добавлены `src/request.ts` и
      `src/request.test.ts`.
- [ ] `temperature: 0` не теряется при сохранении и отправке.
- [ ] Старые `data.json` и старые тесты настроек работают (с учётом
      добавленных полей в ожидаемых объектах).
- [ ] При 400/422 на `stream_options` запрос автоматически повторяется;
      при 401/429/5xx повторов нет.
- [ ] В настройках провайдера есть поля «Температура», «Лимит токенов
      ответа», «Усилие рассуждения» с проверкой ввода.
- [ ] Обновлены `SPEC.md` и `README.md`.
