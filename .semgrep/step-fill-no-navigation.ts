declare const form: HTMLFormElement;
declare const button: HTMLButtonElement;
declare const field: HTMLInputElement;
declare const later: Promise<void>;
// ruleid: autopilot.step-fill-no-navigation
button.click();
// ruleid: autopilot.step-fill-no-navigation
form.submit();
// ruleid: autopilot.step-fill-no-navigation
form.requestSubmit();
// ruleid: autopilot.step-fill-no-navigation
field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
// ruleid: autopilot.step-fill-no-navigation
button.dispatchEvent(new MouseEvent('click'));
// ruleid: autopilot.step-fill-no-navigation
button.dispatchEvent(new PointerEvent('pointerdown'));
// ruleid: autopilot.step-fill-no-navigation
field.focus();
// ruleid: autopilot.step-fill-no-navigation
setTimeout(() => undefined, 10);
// ruleid: autopilot.step-fill-no-navigation
new MutationObserver(() => undefined);
export async function waits(): Promise<void> {
  // ruleid: autopilot.step-fill-no-navigation
  await later;
}
// ok: autopilot.step-fill-no-navigation
field.dispatchEvent(new Event('input', { bubbles: true }));
// ok: autopilot.step-fill-no-navigation
document.addEventListener('click', () => undefined, { capture: true, passive: true });
