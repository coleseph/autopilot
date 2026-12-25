/* eslint-disable max-lines-per-function -- one describe per theme, a case per component */
/**
 * T-907 part 3: the native patterns (sheet, alert, picker, filters, segmented control, column pager,
 * card list, load more, account sheet, tab bar helpers) expose a role, a name and their state, and
 * keep web's behaviour.
 */
import { act, renderHook, screen, userEvent, within } from '@testing-library/react-native';
import { Alert, AccessibilityInfo, Text as RNText } from 'react-native';
import { AccountMenu, initialsOf } from './account';
import { fieldErrorsFrom, useAction, type ActionResult } from './actions';
import { Board, BoardCard } from './board';
import { DataTable } from './data-table';
import { FilterBar } from './filter-bar';
import { LinkTabs } from './link-tabs';
import { Pagination } from './pagination';
import { Select } from './select';
import { ConfirmDialog, Dialog, DialogPanel } from './sheet';
import { MoreList, tabBarScreenOptions } from './shell';
import { expectAccessible, find, show, type HostNode } from './test-support';
import { colors } from './tokens.gen';

const hasRole = (role: string): boolean =>
  find(screen.root as unknown as HostNode, (n) => n.props.accessibilityRole === role);

let focusEvent: jest.SpyInstance;
beforeEach(() => {
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  focusEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => {});
});

describe.each(['light', 'dark'] as const)('T-907 native patterns in the %s theme', (theme) => {
  it('Dialog is a sheet: a header title, its content, a named close, and it closes', async () => {
    const onClose = jest.fn();
    await show(
      <Dialog visible title="Delete resume" onClose={onClose}>
        <DialogPanel>
          <RNText>This cannot be undone.</RNText>
        </DialogPanel>
      </Dialog>,
      theme,
    );
    expect(screen.getByRole('header', { name: 'Delete resume' })).toBeTruthy();
    expect(screen.getByText('This cannot be undone.')).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    expect(focusEvent).toHaveBeenCalledWith(expect.anything(), 'focus');
  });

  it('a closed Dialog renders nothing', async () => {
    await show(
      <Dialog visible={false} title="Hidden" onClose={jest.fn()}>
        <RNText>secret</RNText>
      </Dialog>,
      theme,
    );
    expect(screen.queryByText('secret')).toBeNull();
  });

  it('Select shows the chosen label, opens a radio list and reports the choice', async () => {
    const onChange = jest.fn();
    await show(
      <Select
        accessibilityLabel="Work mode"
        options={[
          { value: 'remote', label: 'Remote' },
          { value: 'onsite', label: 'On site' },
        ]}
        value="remote"
        onChange={onChange}
      />,
      theme,
    );
    const row = screen.getByRole('combobox', { name: 'Work mode, Remote' });
    expect(row.props.accessibilityState).toMatchObject({ expanded: false });
    await userEvent.press(row);
    expect(hasRole('radiogroup')).toBe(true);
    expect(screen.getByRole('radio', { name: 'Remote' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.queryByLabelText('Search options')).toBeNull();
    await userEvent.press(screen.getByRole('radio', { name: 'On site' }));
    expect(onChange).toHaveBeenCalledWith('onsite');
  });

  it('Select adds search above twelve options and filters the list', async () => {
    const options = Array.from({ length: 14 }, (_, i) => ({
      value: `v${String(i)}`,
      label: `Option ${String(i)}`,
    }));
    await show(
      <Select accessibilityLabel="Pick" options={options} value={undefined} onChange={jest.fn()} />,
      theme,
    );
    await userEvent.press(screen.getByRole('combobox', { name: 'Pick, none chosen' }));
    await userEvent.type(screen.getByLabelText('Search options'), '13');
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'Option 13' })).toBeTruthy();
    await userEvent.clear(screen.getByLabelText('Search options'));
    await userEvent.type(screen.getByLabelText('Search options'), 'zzz');
    expect(screen.getByText('No matches')).toBeTruthy();
  });

  it('FilterBar shows chips, opens its sheet and clears', async () => {
    const onClear = jest.fn();
    await show(
      <FilterBar label="Matches" active={['Remote', 'This week']} onClear={onClear}>
        <RNText>filter controls</RNText>
      </FilterBar>,
      theme,
    );
    expect(hasRole('search')).toBe(true);
    expect(screen.getByText('Remote')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filters' }).props.accessibilityHint).toBe(
      '2 filters on',
    );
    await userEvent.press(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByText('filter controls')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Filter matches' })).toBeTruthy();
    await userEvent.press(screen.getAllByRole('button', { name: 'Close' })[0] as never);
    await userEvent.press(screen.getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('LinkTabs is a segmented control with counts and one selected segment', async () => {
    const onSelect = jest.fn();
    await show(
      <LinkTabs
        label="Applications"
        tabs={[
          { id: 'queued', label: 'Queued', count: 4 },
          { id: 'sent', label: 'Sent' },
        ]}
        value="queued"
        onSelect={onSelect}
      />,
      theme,
    );
    expect(hasRole('tablist')).toBe(true);
    expect(screen.getByRole('tab', { name: 'Queued, 4' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    await userEvent.press(screen.getByRole('tab', { name: 'Sent' }));
    expect(onSelect).toHaveBeenCalledWith('sent');
    expectAccessible();
  });

  it('Board has a segmented header with counts, one column in view, and cards that open', async () => {
    const open = jest.fn();
    await show(
      <Board
        label="Applications"
        columns={[
          {
            id: 'queued',
            title: 'Queued',
            count: 1,
            children: (
              <BoardCard
                title="Staff Engineer"
                subtitle="Acme"
                badge={{ text: 'Ready', tone: 'success' }}
                onPress={open}
              />
            ),
          },
          { id: 'sent', title: 'Sent', count: 0, children: null },
        ]}
      />,
      theme,
    );
    expect(screen.getByRole('tab', { name: 'Queued, 1' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByRole('tab', { name: 'Sent, 0' })).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Staff Engineer, Acme, Ready' }));
    expect(open).toHaveBeenCalled();
    await userEvent.press(screen.getByRole('tab', { name: 'Sent, 0' }));
    expect(screen.getByRole('tab', { name: 'Sent, 0' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });

  it('DataTable is a card list: first column as the title, label and value pairs, sort and press', async () => {
    const rows = [
      { id: '1', company: 'Acme', status: 'Sent' },
      { id: '2', company: 'Globex', status: 'Queued' },
    ];
    const onSort = jest.fn();
    const onRowPress = jest.fn();
    await show(
      <DataTable
        caption="Applications"
        columns={[
          {
            key: 'company',
            header: 'Company',
            cell: (r: (typeof rows)[number]) => r.company,
            sortable: true,
          },
          { key: 'status', header: 'Status', cell: (r) => r.status },
        ]}
        rows={rows}
        rowKey={(r) => r.id}
        sort={{ key: 'company', dir: 'asc' }}
        onSort={onSort}
        onRowPress={onRowPress}
        empty={<RNText>No rows</RNText>}
      />,
      theme,
    );
    expect(screen.getByRole('button', { name: 'Company Acme, Status Sent' })).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Company Globex, Status Queued' }));
    expect(onRowPress).toHaveBeenCalledWith(rows[1]);
    await userEvent.press(screen.getByRole('button', { name: 'Sort: Company, ascending' }));
    await userEvent.press(screen.getByRole('button', { name: 'Company, descending' }));
    expect(onSort).toHaveBeenCalledWith('company', 'desc');
  });

  it('DataTable shows its empty state with no rows', async () => {
    await show(
      <DataTable
        caption="x"
        columns={[{ key: 'a', header: 'A', cell: () => 'a' }]}
        rows={[]}
        rowKey={() => 'k'}
        empty={<RNText>No rows</RNText>}
      />,
      theme,
    );
    expect(screen.getByText('No rows')).toBeTruthy();
  });

  it('Pagination keeps a visible Load more while there is more, and shows it busy', async () => {
    const more = jest.fn();
    await show(<Pagination hasMore onLoadMore={more} summary="20 of 60" />, theme);
    expect(screen.getByText('20 of 60')).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Load more' }));
    expect(more).toHaveBeenCalled();
    await show(<Pagination hasMore loading onLoadMore={more} />, theme);
    expect(
      within(screen.root as never)
        .getAllByRole('button', { name: 'Load more' })
        .at(-1)?.props.accessibilityState,
    ).toMatchObject({ busy: true });
  });

  it('Pagination shows nothing to load at the end', async () => {
    await show(<Pagination hasMore={false} onLoadMore={jest.fn()} />, theme);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('AccountMenu names the account, lists its entries, closes then acts', async () => {
    const onClose = jest.fn();
    const signOut = jest.fn();
    await show(
      <AccountMenu
        visible
        onClose={onClose}
        label="Ava Chen"
        secondary="ava@example.com"
        items={[{ id: 'out', label: 'Sign out', onPress: signOut, destructive: true }]}
      />,
      theme,
    );
    expect(screen.getByLabelText('Ava Chen, ava@example.com')).toBeTruthy();
    expect(screen.getByText('AC', { includeHiddenElements: true })).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onClose).toHaveBeenCalled();
    expect(signOut).toHaveBeenCalled();
  });

  it('MoreList lists the secondary destinations as buttons', async () => {
    const go = jest.fn();
    await show(<MoreList items={[{ id: 'settings', label: 'Settings', onPress: go }]} />, theme);
    await userEvent.press(screen.getByRole('button', { name: 'Settings' }));
    expect(go).toHaveBeenCalled();
    expectAccessible();
  });
});

describe('T-907 alert, helpers and shell options', () => {
  it('ConfirmDialog asks with the system alert and answers yes, no, or no on dismiss', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const yes = ConfirmDialog({
      title: 'Delete?',
      message: 'Gone for good',
      confirmLabel: 'Delete',
      destructive: true,
    });
    const [title, message, buttons] = alert.mock.calls[0] ?? [];
    expect([title, message]).toEqual(['Delete?', 'Gone for good']);
    expect(buttons?.map((b) => [b.text, b.style])).toEqual([
      ['Cancel', 'cancel'],
      ['Delete', 'destructive'],
    ]);
    buttons?.[1]?.onPress?.();
    await expect(yes).resolves.toBe(true);
    const no = ConfirmDialog({ title: 'Send?', confirmLabel: 'Send' });
    alert.mock.calls[1]?.[2]?.[0]?.onPress?.();
    await expect(no).resolves.toBe(false);
    const dismissed = ConfirmDialog({ title: 'Send?', confirmLabel: 'Send' });
    alert.mock.calls[2]?.[3]?.onDismiss?.();
    await expect(dismissed).resolves.toBe(false);
    expect(alert.mock.calls[2]?.[2]?.[1]?.style).toBe('default');
  });

  it('initialsOf matches web on its cases', () => {
    expect(
      ['Ava Chen', 'ava.chen@example.com', 'single', '  ', '', 'a-b c'].map(initialsOf),
    ).toEqual(['AC', 'AC', 'S', '?', '?', 'AB']);
  });

  it('fieldErrorsFrom matches web: the first issue wins, unknown paths go to the summary', () => {
    expect(
      fieldErrorsFrom(
        [
          { path: ['title'], message: 'Too short' },
          { path: ['title', 'x'], message: 'Second' },
          { path: ['nope'], message: 'Unknown' },
          { path: [], message: 'Form' },
        ],
        ['title'],
      ),
    ).toEqual({ fields: { title: 'Too short' }, other: ['Unknown', 'Form'] });
  });

  it('useAction tracks pending, keeps the result and turns a throw into plain words', async () => {
    let release: (r: ActionResult) => void = () => {};
    const call = jest.fn(
      () =>
        new Promise<ActionResult>((resolve) => {
          release = resolve;
        }),
    );
    const { result } = await renderHook(() => useAction(call));
    expect(result.current.pending).toBe(false);
    let promise: Promise<ActionResult> = Promise.resolve({ ok: false });
    await act(() => {
      promise = result.current.run();
    });
    expect(result.current.pending).toBe(true);
    await act(async () => {
      release({ ok: true, message: 'Saved' });
      await promise;
    });
    expect(result.current.pending).toBe(false);
    expect(result.current.result).toEqual({ ok: true, message: 'Saved' });
    call.mockRejectedValueOnce(new Error('db exploded: password=hunter2'));
    await act(async () => {
      await result.current.run();
    });
    expect(result.current.result?.ok).toBe(false);
    expect(JSON.stringify(result.current.result)).not.toContain('hunter2');
  });

  it('the tab bar takes the theme colours', () => {
    const light = tabBarScreenOptions({
      name: 'light',
      colors: colors.light,
      shadows: { shadow1: undefined, shadow2: undefined },
    });
    expect(light.tabBarActiveTintColor).toBe(colors.light.primary);
    expect(light.tabBarStyle.backgroundColor).toBe(colors.light.raised);
  });
});
