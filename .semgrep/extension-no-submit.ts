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

declare const button: HTMLButtonElement;
declare const tab: { send(msg: object): void };
// ruleid: autopilot.extension-one-clicker
button.click();
// ruleid: autopilot.extension-one-clicker
button.dispatchEvent(new MouseEvent('click'));
// ok: autopilot.extension-one-clicker
button.addEventListener('click', () => undefined);
// ruleid: autopilot.extension-send-click-message
tab.send({ type: 'send.click', url: 'http://127.0.0.1/', checkClass: 'none' });
// ok: autopilot.extension-send-click-message
tab.send({ type: 'send.state' });
