/**
 * The one thing a step fill leaves in the page (T-754 D17): a listener that reports that the person
 * pressed something, so a later confirmation page can be told from one our own filling caused.
 *
 * It is passive and in the capture phase, so it can neither stop nor change the press. It counts
 * only trusted events: a press made by script, ours included, is never trusted. It reports that a
 * press happened and nothing about where or on what. It is removed by the function it returns, and
 * goes with the page.
 */
export interface PressTarget {
  addEventListener(
    type: 'click',
    cb: (e: { readonly isTrusted: boolean }) => void,
    opts: { capture: true; passive: true },
  ): void;
  removeEventListener(
    type: 'click',
    cb: (e: { readonly isTrusted: boolean }) => void,
    opts: { capture: true },
  ): void;
}

export function watchTrustedPress(target: PressTarget, report: () => void): () => void {
  const onPress = (e: { readonly isTrusted: boolean }): void => {
    if (e.isTrusted) report();
  };
  target.addEventListener('click', onPress, { capture: true, passive: true });
  return () => {
    target.removeEventListener('click', onPress, { capture: true });
  };
}
