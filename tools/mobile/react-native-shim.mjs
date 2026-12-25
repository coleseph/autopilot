// What the screenshot bundle sees as `react-native`: react-native-web plus the one native-only export
// react-native-svg asks for at load time (TurboModuleRegistry, which react-native-web 0.22 dropped).
export * from 'react-native-web-real';
export const TurboModuleRegistry = { get: () => null, getEnforcing: () => null };
