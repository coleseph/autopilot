/** Builders for synthetic snapshots and fake drivers used by the unit tests. */
import type { DomSnapshot, SnapshotControl } from './dom/snapshot.js';
import type { BrowserDriver } from './driver/types.js';

export function control(
  over: Partial<SnapshotControl> & Pick<SnapshotControl, 'name'>,
): SnapshotControl {
  return {
    selector: `[name="${over.name}"]`,
    tag: 'input',
    type: 'text',
    id: '',
    label: over.name,
    groupLabel: '',
    optionValue: '',
    options: [],
    required: false,
    maxLength: null,
    autocomplete: '',
    accept: '',
    visible: true,
    invalid: false,
    empty: true,
    formId: 'application-form',
    ...over,
  };
}

export function snapshot(over: Partial<DomSnapshot> = {}): DomSnapshot {
  return {
    url: 'http://127.0.0.1:4010/greenhouse/fixtureco/jobs/1',
    title: 'Job',
    controls: [],
    buttons: [],
    frames: [],
    challengeMarkers: [],
    headings: [],
    alerts: [],
    ...over,
  };
}

/** `advanceOn` lists extra methods that move to the next snapshot (a page reacting to input). */
export function fakeDriver(snaps: DomSnapshot[], advanceOn: string[] = []) {
  const calls: { method: string; args: unknown[] }[] = [];
  let i = 0;
  const rec =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === 'click' || advanceOn.includes(method)) i = Math.min(i + 1, snaps.length - 1);
      return Promise.resolve();
    };
  const driver: BrowserDriver = {
    runtime: 'playwright',
    snapshot: () => Promise.resolve(snaps[i] as DomSnapshot),
    typeText: rec('typeText'),
    selectOption: rec('selectOption'),
    setChecked: rec('setChecked'),
    setFile: rec('setFile'),
    click: rec('click'),
    screenshot: (mask) => {
      calls.push({ method: 'screenshot', args: [mask] });
      return Promise.resolve(new Uint8Array([1, 2, 3]));
    },
  };
  return { driver, calls };
}
