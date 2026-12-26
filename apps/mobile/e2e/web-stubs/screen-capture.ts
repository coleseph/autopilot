/**
 * Stands in for `expo-screen-capture` in the screenshot export only (T-923). The export runs the app
 * in a desktop browser, which has no screen-capture module, so a screen that shows a sensitive value
 * would fail to render there. Phone builds never resolve this file (metro.config.cjs maps it on the
 * web platform alone), and the real hooks are tested in security/sensitive-ui.test.tsx.
 */
export const usePreventScreenCapture = (): void => undefined;
export const useScreenshotListener = (): void => undefined;
export const enableAppSwitcherProtectionAsync = (): Promise<void> => Promise.resolve();
