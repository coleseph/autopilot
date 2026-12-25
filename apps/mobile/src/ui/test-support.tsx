/** Shared by the component tests: renders inside the providers and walks the host tree for controls. */
import { render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from './theme';

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

export async function show(ui: ReactElement, preference: 'light' | 'dark' = 'light') {
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ThemeProvider preference={preference}>{ui}</ThemeProvider>
    </SafeAreaProvider>,
  );
}

export interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children: (HostNode | string)[];
}

export const textOf = (n: HostNode | string): string =>
  typeof n === 'string' ? n : n.children.map(textOf).join('');

/** Every host element that can be pressed or toggled. */
export function controls(node: HostNode, out: HostNode[] = []): HostNode[] {
  if (
    typeof node.props.onClick === 'function' ||
    typeof node.props.onValueChange === 'function' ||
    typeof node.props.onChangeText === 'function'
  )
    out.push(node);
  for (const c of node.children) if (typeof c !== 'string') controls(c, out);
  return out;
}

export const find = (n: HostNode, test: (n: HostNode) => boolean): boolean =>
  test(n) || n.children.some((c) => typeof c !== 'string' && find(c, test));

export function expectAccessible(): void {
  const list = controls(screen.root as unknown as HostNode);
  for (const c of list) {
    const role = c.props.accessibilityRole ?? c.props.role;
    const label = c.props.accessibilityLabel;
    const name = (typeof label === 'string' ? label.trim() : '') || textOf(c).trim();
    const textInput = typeof c.props.onChangeText === 'function';
    expect([textInput || (role !== undefined && role !== ''), name.length > 0]).toEqual([
      true,
      true,
    ]);
    if (!textInput) expect(c.props.accessibilityState).toBeDefined();
  }
}
