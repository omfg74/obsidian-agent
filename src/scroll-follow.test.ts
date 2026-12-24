import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { followStepTop, scrollDecision, type FollowState, type ScrollEvent } from "./scroll-follow.ts";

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
    // Позиция не менялась (контент вырос снизу, scroll-событий не было),
    // затем пользователь сдвинулся на пиксель вниз: gap большой, но это
    // не отмотка вверх — решение по геометрии, а не сброс направления.
    const s = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 500, maxScroll: 700 }));
    assert.equal(s.tailFollow, false); // 200 px до низа — не у низа
    const near = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 500, maxScroll: 560 }));
    assert.equal(near.tailFollow, true); // 60 px до низа — у низа
  });

  it("микро-дрожание вниз внутри 0.5 px не считается отмоткой", () => {
    const s = scrollDecision({ tailFollow: false, lastScrollTop: 500 }, ev({ scrollTop: 499.7, maxScroll: 500 }));
    assert.equal(s.tailFollow, true);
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