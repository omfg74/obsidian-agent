import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { followAnimStartLast, followAnimYields, followShouldResume, followStepTop, isOwnScroll, nearLogBottom, scrollDecision, shouldFollowLog, type FollowState, type ScrollEvent } from "./scroll-follow.ts";

const SLACK = 80;

function ev(partial: Partial<ScrollEvent> & { scrollTop: number; maxScroll: number }): ScrollEvent {
  return { clamp: false, own: false, slackPx: SLACK, ...partial };
}

describe("scrollDecision: клампинг", () => {
  it("клампинг при отмотке вверх не включает следование", () => {
    // Пользователь отмотал вверх — следование выключено.
    let s: FollowState = scrollDecision({ tailFollow: true, lastScrollTop: 1000 }, ev({ scrollTop: 900, maxScroll: 1000 }));
    assert.equal(s.tailFollow, false);
    // Программное удаление зажимает позицию к низу: событие браузера,
    // намерение пользователя не выражает — флаг не трогаем.
    s = scrollDecision(s, ev({ scrollTop: 820, maxScroll: 820, clamp: true }));
    assert.equal(s.tailFollow, false, "клампинг не должен возвращать пользователя в следование");
    assert.equal(s.lastScrollTop, 820);
  });

  it("клампинг при включённом следовании не выключает его", () => {
    const s = scrollDecision({ tailFollow: true, lastScrollTop: 1000 }, ev({ scrollTop: 1000, maxScroll: 1000, clamp: true }));
    assert.equal(s.tailFollow, true);
  });

  it("событие цикла следования не меняет флаг и запоминает позицию", () => {
    // Большой зазор до низа: геометрия сказала бы «не у низа», но это
    // собственный шаг цикла — следование продолжается.
    const s = scrollDecision({ tailFollow: true, lastScrollTop: 100 }, ev({ scrollTop: 130, maxScroll: 500, own: true }));
    assert.equal(s.tailFollow, true);
    assert.equal(s.lastScrollTop, 130);
  });
});

describe("scrollDecision: отмотка пользователя", () => {
  it("отключает следование на любом размере отмотки вверх", () => {
    for (const px of [1, 5, 30, 79, 200]) {
      const s = scrollDecision({ tailFollow: true, lastScrollTop: 500 }, ev({ scrollTop: 500 - px, maxScroll: 500 }));
      assert.equal(s.tailFollow, false, `отмотка на ${px}px должна отключать следование`);
    }
  });

  it("возврат вниз у низа возобновляет следование", () => {
    let s: FollowState = { tailFollow: false, lastScrollTop: 400 };
    s = scrollDecision(s, ev({ scrollTop: 470, maxScroll: 500 })); // 30 px до низа
    assert.equal(s.tailFollow, true);
  });

  it("скролл вниз, но не до низа, следование не включает", () => {
    const s = scrollDecision({ tailFollow: false, lastScrollTop: 100 }, ev({ scrollTop: 300, maxScroll: 500 }));
    assert.equal(s.tailFollow, false);
  });

  it("первое событие без истории решается геометрией", () => {
    const near = scrollDecision({ tailFollow: true, lastScrollTop: -1 }, ev({ scrollTop: 490, maxScroll: 500 }));
    assert.equal(near.tailFollow, true);
    const far = scrollDecision({ tailFollow: true, lastScrollTop: -1 }, ev({ scrollTop: 100, maxScroll: 500 }));
    assert.equal(far.tailFollow, false);
  });

  it("рост контента между событиями не считается отмоткой", () => {
    // Позиция не менялась: рост контента сам по себе не отмотка и не
    // возврат вниз, поэтому выключенное следование не включается.
    const s = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 500, maxScroll: 700 }));
    assert.equal(s.tailFollow, false); // 200 px до низа — не у низа
    const near = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 500, maxScroll: 560 }));
    assert.equal(near.tailFollow, false); // без движения вниз следование не возобновляется
  });

  it("рост контента при включённом следовании не сбрасывает флаг", () => {
    const s = scrollDecision(
      { tailFollow: true, lastScrollTop: 500 },
      ev({ scrollTop: 500, maxScroll: 700 }),
    );
    assert.equal(s.tailFollow, true);
  });

  it("чужое событие не у низа не выключает уже включённое следование", () => {
    const s = scrollDecision(
      { tailFollow: true, lastScrollTop: 500 },
      ev({ scrollTop: 520, maxScroll: 700 }),
    );
    assert.equal(s.tailFollow, true);
  });

  it("микро-дрожание вниз внутри 0.5 px не считается отмоткой", () => {
    const s = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 499.7, maxScroll: 500 }));
    assert.equal(s.tailFollow, false);
  });

  it("событие у низа без движения вниз не возобновляет следование", () => {
    const s = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 500, maxScroll: 500 }));
    assert.equal(s.tailFollow, false);
  });
});

describe("followStepTop", () => {
  it("у низа цикл завершён", () => {
    assert.equal(followStepTop(100, 100), null);
    assert.equal(followStepTop(99.7, 100), null);
  });

  it("шаг монотонен, не превышает максимум и сходится", () => {
    let top = 0;
    const max = 40;
    let steps = 0;
    for (;;) {
      const next = followStepTop(top, max);
      assert.ok(next !== null, "цикл должен сходиться");
      assert.ok(next > top, "шаг положительный");
      assert.ok(next <= max, "не перескакиваем низ");
      top = next;
      steps += 1;
      assert.ok(steps < 100, "сходимость за разумное число кадров");
      if (max - top <= 0.5) break;
    }
    assert.ok(steps >= 5, "шаги не должны быть мгновенными (это и есть тряска)");
  });

  it("большой всплеск гасится за конечное число кадров", () => {
    let top = 0;
    const max = 2000; // крупный чанк
    let steps = 0;
    while (followStepTop(top, max) !== null) {
      top = followStepTop(top, max)!;
      steps += 1;
      assert.ok(steps < 100);
    }
    assert.ok(steps < 60, `схождение за ${steps} кадров`);
  });

  it("остаток в 1 px добивается шагом в 1 px", () => {
    assert.equal(followStepTop(98, 100), 99);
    assert.equal(followStepTop(99, 100), 100);
    assert.equal(followStepTop(99.6, 100), null);
  });
});

describe("isOwnScroll", () => {
  it("хвост программной установки при включённом следовании — своё", () => {
    assert.equal(
      isOwnScroll({ scrollTop: 1000, lastScrollTop: 1000, programmaticTop: 1000, tailFollow: true }),
      true,
    );
    assert.equal(
      isOwnScroll({ scrollTop: 1000.5, lastScrollTop: 980, programmaticTop: 1000, tailFollow: true }),
      true,
    );
  });

  it("до первой программной установки событие своим не считается", () => {
    assert.equal(
      isOwnScroll({ scrollTop: 0, lastScrollTop: -1, programmaticTop: -1, tailFollow: true }),
      false,
    );
  });

  it("отмотка на 1 px после остановки цикла не своё и снимает следование", () => {
    const own = isOwnScroll({
      scrollTop: 999,
      lastScrollTop: 1000,
      programmaticTop: 1000,
      tailFollow: true,
    });
    assert.equal(own, false, "1 px вверх не должен глотаться допуском совпадения");
    const s = scrollDecision(
      { tailFollow: true, lastScrollTop: 1000 },
      ev({ scrollTop: 999, maxScroll: 1000, own }),
    );
    assert.equal(s.tailFollow, false);
  });

  it("отмотка на 1 px после snap тоже снимает следование", () => {
    const own = isOwnScroll({
      scrollTop: 499,
      lastScrollTop: 500,
      programmaticTop: 500,
      tailFollow: true,
    });
    assert.equal(own, false);
    const s = scrollDecision(
      { tailFollow: true, lastScrollTop: 500 },
      ev({ scrollTop: 499, maxScroll: 500, own }),
    );
    assert.equal(s.tailFollow, false);
  });

  it("возврат точно к прошлой программной позиции возобновляет следование", () => {
    const own = isOwnScroll({
      scrollTop: 1000,
      lastScrollTop: 880,
      programmaticTop: 1000,
      tailFollow: false,
    });
    assert.equal(own, false, "посадка в старый низ после отключения флага — не своё событие");
    const s = scrollDecision(
      { tailFollow: false, lastScrollTop: 880 },
      ev({ scrollTop: 1000, maxScroll: 1000, own }),
    );
    assert.equal(s.tailFollow, true);
  });

  it("кламп вниз не считается своим событием", () => {
    assert.equal(
      isOwnScroll({ scrollTop: 960, lastScrollTop: 1000, programmaticTop: 1000, tailFollow: true }),
      false,
    );
  });

  it("отмотка на 1 px не своя, даже если lastScrollTop отстаёт на кадр", () => {
    const own = isOwnScroll({
      scrollTop: 1199,
      lastScrollTop: 1199,
      programmaticTop: 1200,
      tailFollow: true,
    });
    assert.equal(own, false, "1 px от программной точки не должен глотаться отставанием lastScrollTop");
    const s = scrollDecision(
      { tailFollow: true, lastScrollTop: 1200 },
      ev({ scrollTop: 1199, maxScroll: 1200, own }),
    );
    assert.equal(s.tailFollow, false);
  });
});

describe("followAnimYields", () => {
  it("первый кадр без базы не уступает: сравнивать не с чем", () => {
    // lastSet < 0 — базы нет, отступать не от чего.
    assert.equal(followAnimYields(1000, -1), false);
  });

  it("новый запуск берёт базой текущий scrollTop, а не прошлый низ", () => {
    assert.equal(followAnimStartLast(960), 960);
    assert.equal(followAnimStartLast(1000), 1000);
    // После клампа база уже зажатая позиция: первый кадр не залипает.
    assert.equal(followAnimYields(960, followAnimStartLast(960)), false);
    // Старый низ базой нового запуска быть не должен.
    assert.equal(followAnimYields(960, 1000), true);
  });

  it("PageUp до первого кадра заставляет цикл уступить", () => {
    const start = followAnimStartLast(1000);
    assert.equal(followAnimYields(960, start), true);
  });

  it("позиция совпала с последней установкой — цикл продолжает", () => {
    // Событий не было или событие своё: позицию не двигали.
    assert.equal(followAnimYields(1050, 1050), false);
    // Дробная погрешность внутри допуска — тоже «своё».
    assert.equal(followAnimYields(1050.5, 1050), false);
  });

  it("позицию сдвинул не цикл — цикл уступает", () => {
    // Отмотка пользователя в input-фазе до rAF.
    assert.equal(followAnimYields(950, 1050), true);
    // Кламп или якорь браузера.
    assert.equal(followAnimYields(1200, 1050), true);
    // Сдвиг больше допуска (2 px > 1 px) — уступает.
    assert.equal(followAnimYields(1052, 1050), true);
  });

  it("сдвиг внутри допуска не заставляет цикл уступать", () => {
    // Ровно на границе (1 px == tolerancePx) — не уступает.
    assert.equal(followAnimYields(1051, 1050), false);
    // Чуть за границей (1.5 px > 1 px) — уступает.
    assert.equal(followAnimYields(1051.5, 1050), true);
  });
});

describe("followShouldResume", () => {
  it("после клампа при живом флаге и зазоре цикл нужно запустить снова", () => {
    // Конец хода: черновик снят, Markdown вырос, цикл уступил клампу.
    assert.equal(followShouldResume(true, 2340, false), true);
  });

  it("у низа повторный запуск не нужен", () => {
    assert.equal(followShouldResume(true, 0, false), false);
    assert.equal(followShouldResume(true, 0.5, false), false);
  });

  it("пока цикл уже тянет лог, второй запуск не нужен", () => {
    assert.equal(followShouldResume(true, 2340, true), false);
  });

  it("после отмотки пользователя следование не возобновляется", () => {
    assert.equal(followShouldResume(false, 2340, false), false);
  });
});

describe("shouldFollowLog", () => {
  it("у низа и цикл не идёт — следовать", () => {
    assert.equal(shouldFollowLog(true, false), true);
  });

  it("не у низа, но цикл уже тянет лог — следовать", () => {
    // Mid-glide: зазор может быть больше 80 px, пока цикл догоняет низ.
    assert.equal(shouldFollowLog(false, true), true);
  });

  it("не у низа и цикл не идёт — не следовать", () => {
    assert.equal(shouldFollowLog(false, false), false);
  });

  it("у низа и цикл идёт — следовать", () => {
    assert.equal(shouldFollowLog(true, true), true);
  });
});

describe("nearLogBottom", () => {
  it("у низа и в пределах запаса следование держится", () => {
    assert.equal(nearLogBottom(1000, 500, 500, SLACK), true);
    assert.equal(nearLogBottom(1000, 421, 500, SLACK), true);
  });

  it("на пороге запаса следование уже не держится", () => {
    assert.equal(nearLogBottom(1000, 420, 500, SLACK), false);
  });

  it("кламп на несколько пикселей у низа оставляет лог у низа", () => {
    // Высота сжалась, браузер зажал scrollTop: зазор снова около нуля.
    assert.equal(nearLogBottom(997, 497, 500, SLACK), true);
  });

  it("рост текста без сдвига позиции уводит зазор за порог", () => {
    assert.equal(nearLogBottom(1200, 500, 500, SLACK), false);
  });
});
