/**
 * T-911 section 5 (AC 4): only apps/mobile/src/security/ may reach the phone's storage, clipboard,
 * screen-capture, biometric and device-key modules, so a screen can never write S2 or S3 data to
 * disk or copy it by mistake. The self-ID and answers screens must use SensitiveInput, never a
 * bare TextInput. eslint.config.mjs applies these; tools/mobile-security-rules/rules.test.ts lints
 * planted files to prove each one fires.
 */
const STORAGE_MESSAGE =
  'Only apps/mobile/src/security/ may use storage, file picker, clipboard, screen-capture, biometric or device-key modules (T-911 R2, R7). Use its typed wrappers.';

export const MOBILE_GUARDED_MODULES = [
  'expo-secure-store',
  'expo-clipboard',
  'expo-file-system',
  'expo-document-picker',
  'expo-audio',
  'expo-sqlite',
  '@react-native-async-storage/*',
  'react-native-mmkv',
  'expo-screen-capture',
  'expo-local-authentication',
  'device-key',
  '**/modules/device-key',
  '**/modules/device-key/*',
];

const WEBVIEW_MESSAGE =
  'The app never loads an employer page, or any web page, inside itself (T-920): open it in the system browser with Linking.openURL.';

/** A web view of any kind (T-920 AC 3). The posting and every other page open in the system browser. */
export const MOBILE_NO_WEBVIEW = [
  'react-native-webview',
  'react-native-webview/*',
  '@react-native-community/react-native-webview',
  'react-native-autoheight-webview',
];

/** The web view ban alone: it holds in security/ too, which the storage ban exempts. */
export const MOBILE_NO_WEBVIEW_PATTERN = { group: MOBILE_NO_WEBVIEW, message: WEBVIEW_MESSAGE };

/** The import patterns for apps/mobile/src outside security/. */
export function mobileImportPatterns() {
  return [{ group: MOBILE_GUARDED_MODULES, message: STORAGE_MESSAGE }, MOBILE_NO_WEBVIEW_PATTERN];
}

// The same modules as a regex over a specifier, for the import() and require() forms that
// no-restricted-imports does not see.
const GUARDED_SOURCE =
  '/^(?:expo-secure-store|expo-clipboard|expo-file-system|expo-document-picker|expo-audio|expo-sqlite|@react-native-async-storage\\u002F.+|react-native-mmkv|expo-screen-capture|expo-local-authentication|device-key)(?:\\u002F.*)?$|(?:^|\\u002F)modules\\u002Fdevice-key(?:\\u002F.*)?$/u';

/** no-restricted-syntax entries for the web view ban; they hold in security/ too. */
export const MOBILE_NO_WEBVIEW_SYNTAX = [
  // expo-web-browser's `openBrowserAsync` draws the page inside the app (SFSafariViewController, a
  // Custom Tab). Only the auth session it also offers is allowed, and that lives in src/session.
  {
    selector: "CallExpression[callee.name='openBrowserAsync']",
    message: WEBVIEW_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='openBrowserAsync']",
    message: WEBVIEW_MESSAGE,
  },
  {
    selector: "ImportExpression[source.value='react-native-webview']",
    message: WEBVIEW_MESSAGE,
  },
  {
    selector: "CallExpression[callee.name='require'][arguments.0.value='react-native-webview']",
    message: WEBVIEW_MESSAGE,
  },
];

/** no-restricted-syntax entries: a dynamic import() or a require() of a guarded module. */
export const MOBILE_GUARDED_SYNTAX = [
  ...MOBILE_NO_WEBVIEW_SYNTAX,
  { selector: `ImportExpression[source.value=${GUARDED_SOURCE}]`, message: STORAGE_MESSAGE },
  {
    selector: `CallExpression[callee.name='require'][arguments.0.value=${GUARDED_SOURCE}]`,
    message: STORAGE_MESSAGE,
  },
];

/** The self-ID and answers screens: S3 and S2 values are typed only into SensitiveInput (R11). */
export const MOBILE_SENSITIVE_SCREENS = [
  'apps/mobile/src/app/(app)/self-id/**',
  'apps/mobile/src/app/(app)/answers/**',
  // Where the screens and their routes are (T-923).
  'apps/mobile/src/answers/**',
  'apps/mobile/src/app/(tabs)/more/answers/**',
  // The per-profile answer overrides can hold a risky answer, such as a salary (T-921).
  'apps/mobile/src/profiles/override-row.tsx',
  'apps/mobile/src/app/(tabs)/more/profiles/[[]profileId]/answers.tsx',
];

export const MOBILE_TEXT_INPUT_PATH = {
  name: 'react-native',
  importNames: ['TextInput'],
  message: 'Use SensitiveInput from src/security on the self-ID and answers screens (T-911 R11).',
};
