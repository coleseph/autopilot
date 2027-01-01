// Allowed: the one press, on an answer choice, lives in this file (T-754 D5).
export function pressChoice(el: { click?: () => void }): void {
  el.click?.();
}
