declare const form: HTMLFormElement;
declare const adapter: { submit(...a: unknown[]): Promise<unknown> };
declare function submitForm(...a: unknown[]): Promise<unknown>;
// ruleid: autopilot.extension-no-submit
form.submit();
// ruleid: autopilot.extension-no-submit
form.requestSubmit();
// ruleid: autopilot.extension-no-submit
void adapter.submit();
// ruleid: autopilot.extension-no-submit
void submitForm();
// ruleid: autopilot.extension-no-submit
form.dispatchEvent(new SubmitEvent('submit'));
// ok: autopilot.extension-no-submit
form.addEventListener('submit', () => undefined, { capture: true, passive: true });
