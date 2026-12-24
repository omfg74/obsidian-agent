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
 * - рост контента позицию не меняет и scroll-событий не шлёт, поэтому
 *   уменьшение `scrollTop` между событиями — всегда отмотка пользователя
 *   вверх: она отключает следование при любом размере, даже 1 px;
 * - скролл вниз (или без движения) включает следование, только если
 *   позиция у низа в пределах `slackPx`.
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

/** Обработка одного scroll-события; состояние возвращается новым. */
export function scrollDecision(state: FollowState, ev: ScrollEvent): FollowState {
  const moved: FollowState = { tailFollow: state.tailFollow, lastScrollTop: ev.scrollTop };
  if (ev.own || ev.clamp) return moved;
  // Отмотка вверх: scrollTop уменьшился (рост контента сюда не попадает —
  // он событий не шлёт). Любая отмотка снимает следование.
  if (state.lastScrollTop >= 0 && ev.scrollTop < state.lastScrollTop - 0.5) {
    return { tailFollow: false, lastScrollTop: ev.scrollTop };
  }
  // Скролл вниз или вверх не было (первое событие, рост контента): решение
  // по геометрии «у низа».
  const atBottom = ev.maxScroll - ev.scrollTop < ev.slackPx;
  return { tailFollow: atBottom, lastScrollTop: ev.scrollTop };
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
 * scroll-событие. `lastSet < 0` — цикл ещё ничего не ставил в этом
 * запуске, сравнивать не с чем.
 */
export function followAnimYields(top: number, lastSet: number, tolerancePx = 1): boolean {
  return lastSet >= 0 && Math.abs(top - lastSet) > tolerancePx;
}