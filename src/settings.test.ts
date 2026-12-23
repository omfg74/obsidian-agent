import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_HISTORY_KEEP, assignProviderBase, chatCompletionsUrl, freshSettings, modelsEndpoint, parseHistoryKeepInput, presetById, providerCanList, providerFromPreset, providerLabel, requestHeaders, settingsFromSaved } from "./settings.ts";

test("служебное имя провайдера показывается как адрес", () => {
  assert.equal(providerLabel({ id: "saved", name: "основной", base: "https://api.openai.com/v1", key: "", model: "" }), "api.openai.com");
  assert.equal(providerLabel({ id: "a", name: "домашний", base: "https://api.openai.com/v1", key: "", model: "" }), "домашний");
});

test("старые настройки становятся одним провайдером", () => {
  const settings = settingsFromSaved({ base: "https://api.example/v1", key: "secret", model: "gpt-4o", maxSteps: 4 });
  assert.equal(settings.providers.length, 1);
  assert.equal(settings.providers[0].base, "https://api.example/v1");
  assert.equal(settings.providers[0].key, "secret");
  assert.equal(settings.providers[0].model, "gpt-4o");
  assert.equal(settings.activeId, settings.providers[0].id);
  assert.equal(settings.maxSteps, 4);
});

test("несколько провайдеров читаются как есть", () => {
  const settings = settingsFromSaved({
    activeId: "b",
    maxSteps: 8,
    providers: [
      { id: "a", name: "OpenAI", base: "https://api.openai.com/v1", key: "k1", model: "gpt-4o" },
      { id: "b", name: "другой", base: "https://example/v1", key: "k2", model: "m" },
    ],
  });
  assert.deepEqual(settings.providers.map((item) => item.id), ["a", "b"]);
  assert.equal(settings.activeId, "b");
});

test("чужой activeId не подменяется первым провайдером", () => {
  const settings = settingsFromSaved({
    activeId: "нет",
    providers: [{ id: "a", name: "OpenAI", base: "https://api.openai.com/v1", key: "", model: "gpt-4o" }],
  });
  assert.equal(settings.activeId, "нет");
});

test("пустой список провайдеров не заполняется сам", () => {
  const settings = settingsFromSaved({ providers: [], activeId: "" });
  assert.deepEqual(settings.providers, []);
});

test("преднастройки OpenCode и OpenRouter подставляют адрес, свой и локальный — нет", () => {
  const opencodePreset = presetById("opencode");
  const openrouterPreset = presetById("openrouter");
  const customPreset = presetById("custom");
  const localPreset = presetById("local");
  if (!opencodePreset || !openrouterPreset || !customPreset || !localPreset) throw new Error("нет преднастройки");
  const opencode = providerFromPreset(opencodePreset, "1");
  const openrouter = providerFromPreset(openrouterPreset, "2");
  const custom = providerFromPreset(customPreset, "3");
  const local = providerFromPreset(localPreset, "4");
  assert.equal(opencode.base, "https://opencode.ai/inference/openai/v1");
  assert.equal(opencode.modelsBase, "https://opencode.ai/inference/v1");
  assert.equal(modelsEndpoint(opencode), "https://opencode.ai/inference/v1/models");
  assert.equal(chatCompletionsUrl(opencode), "https://opencode.ai/inference/openai/v1/chat/completions");
  assert.equal(openrouter.base, "https://openrouter.ai/api/v1");
  assert.equal(modelsEndpoint(openrouter), "https://openrouter.ai/api/v1/models");
  assert.equal(custom.base, "");
  assert.equal(local.base, "");
  assert.deepEqual(requestHeaders(local, false), {});
  assert.deepEqual(requestHeaders(custom, false), {});
  local.key = "secret";
  assert.deepEqual(requestHeaders(local, true), { "Content-Type": "application/json", Authorization: "Bearer secret" });
});

test("ключ не обязателен: список моделей доступен без него, заголовка Authorization нет", () => {
  const provider = providerFromPreset(presetById("openrouter")!, "1");
  assert.equal(providerCanList(provider), true);
  assert.deepEqual(requestHeaders(provider, true), { "Content-Type": "application/json" });
  provider.base = "";
  assert.equal(providerCanList(provider), false);
});

test("остальные облачные преднастройки указывают на chat completions", () => {
  const ids = ["anthropic", "cerebras", "fireworks", "sambanova", "huggingface", "nvidia", "minimax", "cohere", "moonshot"];
  for (const id of ids) {
    const preset = presetById(id);
    if (!preset) throw new Error("нет преднастройки " + id);
    const provider = providerFromPreset(preset, id);
    assert.equal(chatCompletionsUrl(provider), preset.base + "/chat/completions");
    assert.equal(provider.modelsBase, undefined);
  }
  const perplexity = presetById("perplexity");
  if (!perplexity) throw new Error("нет преднастройки");
  const provider = providerFromPreset(perplexity, "p");
  assert.equal(chatCompletionsUrl(provider), "https://api.perplexity.ai/chat/completions");
  assert.equal(modelsEndpoint(provider), "https://api.perplexity.ai/v1/models");
});

test("чужой адрес OpenCode больше не берёт его список моделей", () => {
  const preset = presetById("opencode");
  if (!preset) throw new Error("нет преднастройки");
  const provider = providerFromPreset(preset, "1");
  assignProviderBase(provider, "https://example/v1");
  assert.equal(provider.modelsBase, undefined);
  assert.equal(provider.preset, undefined);
  assert.equal(modelsEndpoint(provider), "https://example/v1/models");
});

test("локальный провайдер после адреса остаётся рабочим", () => {
  const preset = presetById("local");
  if (!preset) throw new Error("нет преднастройки");
  const provider = providerFromPreset(preset, "1");
  assignProviderBase(provider, "http://192.168.1.10:11434/v1");
  assert.equal(provider.preset, "local");
  assert.equal(providerCanList(provider), true);
});

test("сохранённый адрес моделей читается, старое поле access игнорируется", () => {
  const settings = settingsFromSaved({
    activeId: "local",
    providers: [{
      id: "local",
      name: "Локальная",
      base: "http://192.168.1.10:11434/v1",
      key: "",
      model: "qwen",
      access: "open",
      preset: "local",
    }],
  });
  assert.equal(settings.providers[0].preset, "local");
  assert.deepEqual(requestHeaders(settings.providers[0], false), {});
  assert.throws(() => settingsFromSaved({
    providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "", modelsBase: "  " }],
  }), /адресом моделей/);
});

test("таймаут провайдера читается в секундах, пустое поле не подменяется", () => {
  const settings = settingsFromSaved({
    activeId: "local",
    providers: [{
      id: "local",
      name: "Локальная",
      base: "http://192.168.1.10:11434/v1",
      key: "",
      model: "qwen",
      timeout: 180,
    }],
  });
  assert.equal(settings.providers[0].timeout, 180);
  const plain = settingsFromSaved({
    providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "" }],
  });
  assert.equal(plain.providers[0].timeout, undefined);
  assert.throws(() => settingsFromSaved({
    providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "", timeout: 0 }],
  }), /таймаут/);
  assert.throws(() => settingsFromSaved({
    providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "", timeout: "180" }],
  }), /таймаут/);
});

test("старый провайдер без параметров генерации читается и не получает их", () => {
  const settings = settingsFromSaved({
    providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "m" }],
  });
  const provider = settings.providers[0];
  assert.equal("temperature" in provider, false);
  assert.equal("maxTokens" in provider, false);
  assert.equal("reasoningEffort" in provider, false);
});

test("явные undefined параметров генерации не создают полей и не падают", () => {
  const settings = settingsFromSaved({
    providers: [{
      id: "a", name: "A", base: "https://example/v1", key: "", model: "m",
      temperature: undefined, maxTokens: undefined, reasoningEffort: undefined,
    }],
  });
  const provider = settings.providers[0];
  assert.equal("temperature" in provider, false);
  assert.equal("maxTokens" in provider, false);
  assert.equal("reasoningEffort" in provider, false);
});

test("параметры генерации читаются с границами, ноль температуры не теряется", () => {
  const settings = settingsFromSaved({
    providers: [{
      id: "a", name: "A", base: "https://example/v1", key: "", model: "m",
      temperature: 0, maxTokens: 1, reasoningEffort: "low",
    }],
  });
  assert.equal(settings.providers[0].temperature, 0);
  assert.equal(settings.providers[0].maxTokens, 1);
  assert.equal(settings.providers[0].reasoningEffort, "low");
  const upper = settingsFromSaved({
    providers: [{
      id: "a", name: "A", base: "https://example/v1", key: "", model: "m",
      temperature: 2, maxTokens: 1000000, reasoningEffort: "high",
    }],
  });
  assert.equal(upper.providers[0].temperature, 2);
  assert.equal(upper.providers[0].maxTokens, 1000000);
  assert.equal(upper.providers[0].reasoningEffort, "high");
  const medium = settingsFromSaved({
    providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "m", reasoningEffort: "medium" }],
  });
  assert.equal(medium.providers[0].reasoningEffort, "medium");
});

test("битые параметры генерации не подменяются молча", () => {
  for (const bad of [-0.1, 2.1, "0.5", NaN]) {
    assert.throws(() => settingsFromSaved({
      providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "m", temperature: bad }],
    }), /температура провайдера повреждена/, "ожидалась ошибка для " + String(bad));
  }
  for (const bad of [0, 1.5, "100", 1000001]) {
    assert.throws(() => settingsFromSaved({
      providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "m", maxTokens: bad }],
    }), /лимит токенов провайдера повреждён/, "ожидалась ошибка для " + String(bad));
  }
  for (const bad of ["max", 5]) {
    assert.throws(() => settingsFromSaved({
      providers: [{ id: "a", name: "A", base: "https://example/v1", key: "", model: "m", reasoningEffort: bad }],
    }), /усилие рассуждения повреждено/, "ожидалась ошибка для " + String(bad));
  }
});

test("шаги принимаются до 100 и не выше", () => {
  assert.equal(settingsFromSaved({ providers: [], maxSteps: 100 }).maxSteps, 100);
  assert.throws(() => settingsFromSaved({ providers: [], maxSteps: 101 }), /шаги/);
  assert.throws(() => settingsFromSaved({ providers: [], maxSteps: 0 }), /шаги/);
});

test("historyKeep по умолчанию 6, старые настройки читаются без поля", () => {
  assert.equal(freshSettings().historyKeep, DEFAULT_HISTORY_KEEP);
  assert.equal(settingsFromSaved({ providers: [] }).historyKeep, 6);
  assert.equal(settingsFromSaved({ base: "https://api.example/v1", key: "", model: "m" }).historyKeep, 6);
  assert.equal(settingsFromSaved({}).historyKeep, 6);
});

test("historyKeep читает валидные значения и границы", () => {
  assert.equal(settingsFromSaved({ providers: [], historyKeep: 0 }).historyKeep, 0);
  assert.equal(settingsFromSaved({ providers: [], historyKeep: 6 }).historyKeep, 6);
  assert.equal(settingsFromSaved({ providers: [], historyKeep: 50 }).historyKeep, 50);
  assert.equal(settingsFromSaved({ base: "https://api.example/v1", key: "", model: "m", historyKeep: 12 }).historyKeep, 12);
});

test("битый historyKeep не подменяется молча", () => {
  for (const bad of [1.5, -1, 51, "6", null, {}, [], NaN, Infinity, true]) {
    assert.throws(() => settingsFromSaved({ providers: [], historyKeep: bad }), /история в настройках повреждена/, "ожидалась ошибка для " + String(bad));
  }
});

test("parseHistoryKeepInput: пустая строка — не ноль", () => {
  // Number("") === 0 и Number("   ") === 0: пустой ввод поля настроек
  // не должен молча сохранять historyKeep = 0.
  assert.equal(parseHistoryKeepInput(""), null);
  assert.equal(parseHistoryKeepInput("   "), null);
  assert.equal(parseHistoryKeepInput("\t "), null);
});

test("parseHistoryKeepInput: принимает только целое 0–50", () => {
  assert.equal(parseHistoryKeepInput("0"), 0);
  assert.equal(parseHistoryKeepInput("6"), 6);
  assert.equal(parseHistoryKeepInput("50"), 50);
  assert.equal(parseHistoryKeepInput(" 6 "), 6);
  assert.equal(parseHistoryKeepInput("07"), 7);
});

test("parseHistoryKeepInput: форматы, которые пропускает Number, отклоняются", () => {
  for (const bad of ["1e1", "0x10", "+5", "-1", "1.5", "51", "abc", "6 шт", "99999999999999999999", "六"]) {
    assert.equal(parseHistoryKeepInput(bad), null, "ожидался null для " + bad);
  }
});

test("режим сохраняется, старые настройки остаются all", () => {
  assert.equal(settingsFromSaved({ providers: [], maxSteps: 4 }).mode, "all");
  assert.equal(settingsFromSaved({ providers: [], mode: "chat" }).mode, "chat");
  assert.equal(settingsFromSaved({ providers: [], mode: "write" }).mode, "write");
  assert.equal(settingsFromSaved({ providers: [], mode: "delete" }).mode, "delete");
  assert.throws(() => settingsFromSaved({ providers: [], mode: "ask" }), /режим/);
  assert.throws(() => settingsFromSaved({ providers: [], mode: "" }), /режим/);
});

test("сеть включена по умолчанию и читается из настроек", () => {
  assert.equal(settingsFromSaved({ providers: [] }).web, true);
  assert.equal(settingsFromSaved({ providers: [], web: false }).web, false);
  assert.equal(settingsFromSaved({ providers: [], web: true }).web, true);
  assert.equal(freshSettings().web, true);
  assert.throws(() => settingsFromSaved({ providers: [], web: "да" }), /настройка поиска повреждена/);
  assert.throws(() => settingsFromSaved({ providers: [], web: 1 }), /настройка поиска повреждена/);
});

test("автосжатие включено по умолчанию и читается из настроек", () => {
  assert.equal(freshSettings().autoCompact, true);
  assert.equal(settingsFromSaved({ providers: [] }).autoCompact, true);
  assert.equal(settingsFromSaved({ providers: [], autoCompact: false }).autoCompact, false);
  assert.equal(settingsFromSaved({ providers: [], autoCompact: true }).autoCompact, true);
  // легаси-формат и пустые настройки тоже получают значение по умолчанию
  assert.equal(settingsFromSaved({ base: "https://api.example/v1", key: "", model: "m" }).autoCompact, true);
  assert.equal(settingsFromSaved({}).autoCompact, true);
  assert.throws(() => settingsFromSaved({ providers: [], autoCompact: "да" }), /настройка сжатия повреждена/);
  assert.throws(() => settingsFromSaved({ providers: [], autoCompact: 1 }), /настройка сжатия повреждена/);
});

test("битый провайдер не превращается в рабочий", () => {
  assert.throws(() => settingsFromSaved({ providers: [{ id: "a" }] }), /повреждён|без /);
  assert.throws(() => settingsFromSaved({
    providers: [
      { id: "a", name: "A", base: "", key: "", model: "" },
      { id: "a", name: "B", base: "", key: "", model: "" },
    ],
  }), /одинаковым id/);
});
