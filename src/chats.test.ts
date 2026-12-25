import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "./agent.ts";
import { CONTEXT_USED_VERSION, contextLabel, costLabel, newSession, nextContextUsed, sessionForSave, sessionTitle, sessionsFromSaved, stripImages, type Session } from "./chats.ts";

test("новый чат начинается с пустого конспекта", () => {
  assert.equal(newSession().summary, "");
});

test("конспект чата читается, старый чат без поля — пустой", () => {
  const saved = sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false }],
  });
  assert.equal(saved?.sessions[0].summary, "");
  const withSummary = sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, summary: "конспект" }],
  });
  assert.equal(withSummary?.sessions[0].summary, "конспект");
  // битый summary — ошибка, а не молчаливая пустая строка
  assert.throws(() => sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, summary: 42 }],
  }), /чат повреждён/);
  assert.throws(() => sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, summary: null }],
  }), /чат повреждён/);
});

test("название чата берётся из первой реплики", () => {
  assert.equal(sessionTitle([{ kind: "user", text: "поправь лекцию" }]), "поправь лекцию");
  assert.equal(sessionTitle([]), "чат");
});

test("картинка не остаётся в сохранённом контексте", () => {
  const history: ChatMessage[] = [{
    role: "user",
    content: [
      { type: "text", text: "картинка кадр.png" },
      { type: "image_url", image_url: { url: "data:image/png;base64,aaaa" } },
    ],
  }];
  const stored = stripImages(history);
  assert.equal(stored.imagesOmitted, true);
  assert.deepEqual(stored.history[0].content, "картинка кадр.png");
  assert.deepEqual(history[0].content, [
    { type: "text", text: "картинка кадр.png" },
    { type: "image_url", image_url: { url: "data:image/png;base64,aaaa" } },
  ]);
});

test("битый чат не превращается в пустой", () => {
  assert.equal(sessionsFromSaved({}), null);
  assert.throws(() => sessionsFromSaved({ sessions: [{ id: "a" }] }), /чат/);
  const saved = sessionsFromSaved({
    sessionId: "нет",
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false }],
  });
  assert.equal(saved?.sessionId, "нет");
  assert.equal(saved?.sessions.length, 1);
  assert.equal(saved?.sessions[0].contextUsed, null);
});

test("сохранённый размер контекста читается, битый не обнуляется", () => {
  const saved = sessionsFromSaved({
    sessionId: "a",
    contextUsedVersion: CONTEXT_USED_VERSION,
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextUsed: 1200 }],
  });
  assert.equal(saved?.sessions[0].contextUsed, 1200);
  assert.throws(() => sessionsFromSaved({
    contextUsedVersion: CONTEXT_USED_VERSION,
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextUsed: "1200" }],
  }), /чат повреждён/);
});

test("старый data.json без метки читает contextUsed как null", () => {
  // Значение могло накопиться старым алгоритмом: оно не описывает контекст.
  const saved = sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextUsed: 200000 }],
  });
  assert.equal(saved?.sessions[0].contextUsed, null);
  // Битое значение без метки тоже не ошибка: доверять ему нельзя в любом случае.
  const broken = sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextUsed: "мусор" }],
  });
  assert.equal(broken?.sessions[0].contextUsed, null);
});

test("счётчик обнуляется в копии без картинок и с отброшенными ходами", () => {
  const base: Session = { ...newSession(), contextUsed: 5000 };
  // Картинки убраны при сохранении: снимок считает их, сохранённая история — нет.
  const withImage: Session = {
    ...base,
    history: [{
      role: "user",
      content: [
        { type: "text", text: "кадр" },
        { type: "image_url", image_url: { url: "data:image/png;base64,aaaa" } },
      ],
    }],
  };
  const storedImage = sessionForSave(withImage);
  assert.equal(storedImage.contextUsed, null);
  assert.equal(storedImage.imagesOmitted, true);
  // История в памяти не меняется.
  assert.equal(withImage.contextUsed, 5000);
  assert.equal(Array.isArray(withImage.history[0].content), true);
  // Ходы отброшены по размеру: снимок описывает их, сохранённая копия — нет.
  const chunk = "x".repeat(800_000);
  const long: Session = {
    ...base,
    history: [
      { role: "user", content: chunk + "1" },
      { role: "user", content: chunk + "2" },
      { role: "user", content: chunk + "3" },
    ],
  };
  const storedLong = sessionForSave(long);
  assert.equal(storedLong.contextUsed, null);
  assert.equal(storedLong.history.length, 2);
  assert.equal(long.history.length, 3);
  // Ничего не убрано: счётчик описывает сохранённую историю и сохраняется.
  const plain: Session = { ...base, history: [{ role: "user", content: "привет" }] };
  assert.equal(sessionForSave(plain).contextUsed, 5000);
});

test("после перезагрузки липкий imagesOmitted не обнуляет счётчик", () => {
  // Чат когда-то содержал картинку: флаг остался липким, но история
  // прочитана уже без картинок. stripImages ничего не убирает, снимок
  // описывает сохранённую историю — он выживает; флаг для UI остаётся.
  const reloaded: Session = {
    ...newSession(),
    history: [{ role: "user", content: "кадр описан" }],
    imagesOmitted: true,
    contextUsed: 5000,
  };
  const stored = sessionForSave(reloaded);
  assert.equal(stored.contextUsed, 5000);
  assert.equal(stored.imagesOmitted, true);
});

test("счётчик показывает размер последнего запроса, а не накапливает", () => {
  assert.equal(nextContextUsed({ prompt: 400, completion: 20 }), 420);
  assert.equal(nextContextUsed({ prompt: 500, completion: 30 }), 530);
  // на раздутом значении счётчик всё равно возвращается к реальному размеру
  assert.equal(nextContextUsed({ prompt: 5100, completion: 100 }), 5200);
});

test("подпись счётчика группирует тысячи и не выдумывает окно", () => {
  assert.equal(contextLabel(8300, 128000), "8 300 / 128 000");
  assert.equal(contextLabel(8300, null), "8 300");
  assert.equal(contextLabel(12, null), "12");
});

test("подпись стоимости: явный ноль — $0, иначе до 6 знаков", () => {
  assert.equal(costLabel(0), "$0");
  assert.equal(costLabel(0.0012), "$0.0012");
  assert.equal(costLabel(0.0012345678), "$0.001235");
  assert.equal(costLabel(0.5), "$0.5");
  assert.equal(costLabel(12), "$12");
});

test("стоимость сохраняется и читается вместе со счётчиком", () => {
  const saved = sessionsFromSaved({
    contextUsedVersion: CONTEXT_USED_VERSION,
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextUsed: 1200, contextCost: 0.0012 }],
  });
  assert.equal(saved?.sessions[0].contextCost, 0.0012);
  // Явный ноль — не null: провайдер прислал 0.
  const zero = sessionsFromSaved({
    contextUsedVersion: CONTEXT_USED_VERSION,
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextCost: 0 }],
  });
  assert.equal(zero?.sessions[0].contextCost, 0);
  // Битое значение с меткой — ошибка, а не молчаливая подмена.
  assert.throws(() => sessionsFromSaved({
    contextUsedVersion: CONTEXT_USED_VERSION,
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextCost: "много" }],
  }), /чат повреждён/);
});

test("без метки версии стоимость читается как null", () => {
  const saved = sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextCost: 0.0012 }],
  });
  assert.equal(saved?.sessions[0].contextCost, null);
  // Битое значение без метки тоже не ошибка: доверять ему нельзя в любом случае.
  const broken = sessionsFromSaved({
    sessions: [{ id: "a", title: "лекция", lines: [], history: [], imagesOmitted: false, contextCost: "мусор" }],
  });
  assert.equal(broken?.sessions[0].contextCost, null);
});

test("стоимость обнуляется в копии без картинок и с отброшенными ходами", () => {
  const base: Session = { ...newSession(), contextUsed: 5000, contextCost: 0.0012 };
  const withImage: Session = {
    ...base,
    history: [{
      role: "user",
      content: [
        { type: "text", text: "кадр" },
        { type: "image_url", image_url: { url: "data:image/png;base64,aaaa" } },
      ],
    }],
  };
  const storedImage = sessionForSave(withImage);
  assert.equal(storedImage.contextCost, null);
  // История в памяти не меняется.
  assert.equal(withImage.contextCost, 0.0012);
  const chunk = "x".repeat(800_000);
  const long: Session = {
    ...base,
    history: [
      { role: "user", content: chunk + "1" },
      { role: "user", content: chunk + "2" },
      { role: "user", content: chunk + "3" },
    ],
  };
  assert.equal(sessionForSave(long).contextCost, null);
  // Ничего не убрано: стоимость описывает сохранённую историю и сохраняется.
  const plain: Session = { ...base, history: [{ role: "user", content: "привет" }] };
  assert.equal(sessionForSave(plain).contextCost, 0.0012);
});
