/**
 * Машина состояний следования лога чата за низом: чистые решения без DOM,
 * чтобы сценарии «клампинг не меняет намерение», «отмотка вверх отключает
 * следование даже на пару пикселей» и «возврат вниз возобновляет» были
 * покрыты тестами, а не только ручными проверками.
 *
 * Контракт:
 * - Собственный скролл цикла следования (`own`) и клампинг браузера после
 *   программного удаления узлов (`clamp`) не выражают намерение
 *   пользователя и флаг следования не меняют;
 * - `own` — хвост последней программной установки, пока следование ещё
 *   включено и позиция не уехала вверх: отмотка даже на 1 px своим
 *   событием не считается, а возврат к той же точке после отключения
 *   следования своим не является и может снова включить флаг;
 * - рост контента позицию не меняет и scroll-событий не шлёт, поэтому
 *   уменьшение `scrollTop` между событиями — всегда отмотка пользователя
 *   вверх: она отключает следование при любом размере, даже 1 px;
 * - возврат вниз у низа (запас `slackPx`) возобновляет следование:
 *   запас включает его, но не выключает;
 * - если позиция не у низа и отмотки вверх не было, прежний `tailFollow`
 *   сохраняется: чужое или запоздавшее событие с зазором ≥ `slackPx`
 *   уже включённое следование не сбрасывает.
 */

export interface FollowState {
  /** Лог прижат к низу и следует за новым текстом. */
  tailFollow: boolean;
  /** `scrollTop` прошлого события; -1 — событий ещё не было. */
  lastScrollTop: number;
}

export interface ScrollEvent {
  scrollTop: number;
  /** Максимум прокрутки: `scrollHeight - clientHeight`. */
  maxScroll: number;
  /** Событие создал браузер клампингом после программного удаления. */
  clamp: boolean;
  /** Событие — собственный шаг цикла плавного следования. */
  own: boolean;
  /** Запас до низа для решения «возврат вниз»: считать ли у низа. */
  slackPx: number;
}

export interface OwnScrollInput {
  scrollTop: number;
  /** `scrollTop` прошлого события; -1 — событий ещё не было. */
  lastScrollTop: number;
  /** Последняя программная установка `scrollTop`; -1 — ещё не было. */
  programmaticTop: number;
  /** Пока следование выключено, совпадение с прошлой установкой — не своё. */
  tailFollow: boolean;
}

/**
 * Своё scroll-событие: хвост программной установки, а не жест пользователя.
 * Совпадение с последней установкой само по себе недостаточно: отмотка
 * вверх даже на 1 px снимает следование, а посадка в ту же точку после
 * отключения флага должна пройти через `scrollDecision` как возврат вниз.
 */
export function isOwnScroll(input: OwnScrollInput, tolerancePx = 1): boolean {
  if (!input.tailFollow) return false;
  if (input.programmaticTop < 0) return false;
  if (Math.abs(input.scrollTop - input.programmaticTop) > tolerancePx) return false;
  // Отмотка от самой программной точки, даже если lastScrollTop ещё
  // отстаёт на кадр и не видит уменьшение.
  if (input.scrollTop < input.programmaticTop - 0.5) return false;
  if (input.lastScrollTop >= 0 && input.scrollTop < input.lastScrollTop - 0.5) return false;
  return true;
}

/** Обработка одного scroll-события; состояние возвращается новым. */
export function scrollDecision(state: FollowState, ev: ScrollEvent): FollowState {
  const moved: FollowState = { tailFollow: state.tailFollow, lastScrollTop: ev.scrollTop };
  if (ev.own || ev.clamp) return moved;
  // Отмотка вверх: scrollTop уменьшился. Любая отмотка снимает следование.
  if (state.lastScrollTop >= 0 && ev.scrollTop < state.lastScrollTop - 0.5) {
    return { tailFollow: false, lastScrollTop: ev.scrollTop };
  }
  const atBottom = ev.maxScroll - ev.scrollTop < ev.slackPx;
  // Первое событие без истории: направления ещё нет, решаем по геометрии.
  if (state.lastScrollTop < 0) {
    return { tailFollow: atBottom, lastScrollTop: ev.scrollTop };
  }
  // У низа — возобновляем следование только если уже следуем или позиция
  // реально ушла вниз: событие без движения после колеса вверх не должно
  // снова включить флаг. Не у низа — оставляем прежний флаг.
  // Запас slackPx больше не выключает уже включённое следование.
  if (atBottom) {
    const returnedDown = ev.scrollTop > state.lastScrollTop + 0.5;
    if (state.tailFollow || returnedDown) {
      return { tailFollow: true, lastScrollTop: ev.scrollTop };
    }
    return moved;
  }
  return moved;
}

/**
 * Доля кадра цикла плавного следования: следующий `scrollTop` или null,
 * когда низ достигнут. Доля 0.3: всплеск ~40 px гасится за ~10 кадров
 * (~0.16 с) — быстрее приходит следующий чанк, медленнее выглядит
 * дёрганьем; шаг не меньше 1 px, чтобы остаток добивался.
 */
export function followStepTop(top: number, max: number, factor = 0.3): number | null {
  if (max - top <= 0.5) return null;
  return Math.min(max, top + Math.max(1, Math.ceil((max - top) * factor)));
}

/**
 * Должен ли цикл уступить кадр: если `scrollTop` сместился больше чем на
 * допуск после последней установки цикла, позицию изменило не цикл
 * (отмотка пользователя в input-фазе до rAF, кламп, якорь) — перетирать
 * нельзя: цикл тянул бы отмотку обратно, а его собственное событие
 * засчиталось бы как «своё», отмотка терялась бы, а перетягивание
 * выглядело бы дёрганьем. Цикл останавливается, решение примет
 * scroll-событие. `lastSet < 0` — цикл ещё ничего не ставил и базы нет.
 * Новый запуск обязан взять базой текущий `scrollTop`: после клампа это
 * уже зажатая позиция, а PageUp до первого кадра тогда виден как сдвиг.
 */
export function followAnimYields(top: number, lastSet: number, tolerancePx = 1): boolean {
  return lastSet >= 0 && Math.abs(top - lastSet) > tolerancePx;
}

/**
 * База уступки нового запуска цикла: текущая позиция лога, а не `-1` и не
 * установка прошлого запуска. Иначе первый кадр либо слеп к PageUp, либо
 * залипает после клампа на старом низе.
 */
export function followAnimStartLast(scrollTop: number): number {
  return scrollTop;
}

/**
 * После чужого scroll-события цикл мог остановиться, хотя следование
 * ещё включено: кламп в конце хода снимает черновик, Markdown успевает
 * вырасти, и до низа снова большой зазор. Если флаг жив, цикл не идёт
 * и низ не достигнут — следование нужно запустить снова. Пока цикл
 * тянет лог, повторный запуск не нужен: цель и так динамическая.
 */
export function followShouldResume(tailFollow: boolean, gap: number, animRunning: boolean): boolean {
  return tailFollow && !animRunning && gap > 0.5;
}

/**
 * Пользователь у низа лога: зазор меньше запаса. Решение по геометрии,
 * а не по липкому флагу: кламп на несколько пикселей у низа оставляет
 * зазор около нуля, и следование не должно от этого отключаться.
 */
export function nearLogBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  slackPx: number,
): boolean {
  return scrollHeight - scrollTop - clientHeight < slackPx;
}

/**
 * Следовать за выводом: лог у низа по геометрии до обновления DOM, либо
 * цикл уже тянет позицию. Mid-glide зазор часто больше запаса 80 px —
 * один снимок геометрии тогда ошибочно решил бы «пользователь не внизу».
 * Липкий `tailFollow` сюда не входит: после клампа у низа решение снова
 * геометрическое.
 */
export function shouldFollowLog(nearBottom: boolean, animRunning: boolean): boolean {
  return nearBottom || animRunning;
}
