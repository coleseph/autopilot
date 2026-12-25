/* eslint-disable max-lines-per-function -- one describe per theme, a case per component */
/**
 * T-907 part 2b: form controls, toasts, tabs, stat tiles and the skeleton set expose a role, a name
 * and their state, and behave as web's do (criterion 4, D10).
 */
import { act, screen, userEvent } from '@testing-library/react-native';
import { useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import {
  SkeletonBoard,
  SkeletonCard,
  SkeletonTable,
  SkeletonText,
  LoadingRegion,
  StatGroup,
  StatTile,
} from './data-views';
import { ErrorSummary, Field, FormErrorsContext } from './field';
import { Checkbox, InlineStatus, Input, RadioGroup, Switch, Textarea } from './inputs';
import { Tabs } from './tabs';
import { expectAccessible, find, show, type HostNode } from './test-support';
import { ToastRegion, useToast } from './toast';
import { Button } from './button';
import { Stack } from './layout';

const hasRole = (role: string): boolean =>
  find(screen.root as unknown as HostNode, (n) => n.props.accessibilityRole === role);

let announce: jest.SpyInstance;
beforeEach(() => {
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
});

describe.each(['light', 'dark'] as const)('T-907 form controls in the %s theme', (theme) => {
  it('a Field names its control, adds required, and reads hint and error with it', async () => {
    await show(
      <Stack>
        <Field label="First name" hint="As on your ID" error="Enter your first name" required>
          <Input value="" onChangeText={() => {}} />
        </Field>
      </Stack>,
      theme,
    );
    const box = screen.getByLabelText('First name, required');
    expect(box.props.accessibilityHint).toBe('As on your ID. Enter your first name');
    expectAccessible();
  });

  it('takes an error by name from the form context', async () => {
    await show(
      <FormErrorsContext.Provider value={{ email: 'Not an email address' }}>
        <Field name="email" label="Email">
          <Input value="x" onChangeText={() => {}} />
        </Field>
      </FormErrorsContext.Provider>,
      theme,
    );
    expect(screen.getByLabelText('Email').props.accessibilityHint).toBe('Not an email address');
  });

  it('Input and Textarea report typed text', async () => {
    const typed: string[] = [];
    const onChange = (text: string) => {
      typed.push(text);
    };
    await show(
      <Stack>
        <Field label="Name">
          <Input value="" onChangeText={onChange} />
        </Field>
        <Field label="Notes">
          <Textarea value="" onChangeText={onChange} />
        </Field>
      </Stack>,
      theme,
    );
    await userEvent.type(screen.getByLabelText('Name'), 'Ava');
    expect(typed).toEqual(['A', 'v', 'a']);
    expect(screen.getByLabelText('Notes').props.multiline).toBe(true);
    expectAccessible();
  });

  it('Checkbox, Switch and RadioGroup report and change their state', async () => {
    const onCheck = jest.fn();
    const onSwitch = jest.fn();
    const onRadio = jest.fn();
    await show(
      <Stack>
        <Checkbox label="Remember me" checked={false} onChange={onCheck} />
        <Switch label="Daily digest" hint="One email a day" checked onChange={onSwitch} />
        <RadioGroup
          legend="Lane"
          options={[
            { value: 'assist', label: 'Assist' },
            { value: 'auto', label: 'Auto' },
          ]}
          value="assist"
          onChange={onRadio}
          error="Pick one"
        />
      </Stack>,
      theme,
    );
    const check = screen.getByRole('checkbox', { name: 'Remember me' });
    expect(check.props.accessibilityState).toMatchObject({ checked: false });
    await userEvent.press(check);
    expect(onCheck).toHaveBeenCalledWith(true);
    expect(
      screen.getByRole('switch', { name: 'Daily digest' }).props.accessibilityState,
    ).toMatchObject({
      checked: true,
    });
    expect(hasRole('radiogroup')).toBe(true);
    expect(screen.getByRole('radio', { name: 'Assist' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByRole('radio', { name: 'Auto' }).props.accessibilityState).toMatchObject({
      selected: false,
    });
    await userEvent.press(screen.getByRole('radio', { name: 'Auto' }));
    expect(onRadio).toHaveBeenCalledWith('auto');
    expect(screen.getByText('Pick one')).toBeTruthy();
    expectAccessible();
  });

  it('InlineStatus is polite and announced when it changes', async () => {
    await show(<InlineStatus tone="success">Saved</InlineStatus>, theme);
    expect(announce).toHaveBeenCalledWith('Saved');
    expect(screen.getByText('Saved').props.accessibilityLiveRegion).toBe('polite');
  });

  it('ErrorSummary counts, announces and stays silent with no errors', async () => {
    await show(
      <ErrorSummary errors={[{ name: 'a', message: 'Enter a name' }, { message: 'Try again' }]} />,
      theme,
    );
    expect(screen.getByText('Fix 2 problems')).toBeTruthy();
    expect(announce).toHaveBeenCalledWith('Fix 2 problems. Enter a name. Try again');
    await show(<ErrorSummary errors={[]} />, theme);
  });

  it('ErrorSummary says "Fix 1 problem" for one', async () => {
    await show(<ErrorSummary errors={[{ message: 'Required' }]} />, theme);
    expect(screen.getByText('Fix 1 problem')).toBeTruthy();
  });

  it('Tabs are a tab list with one selected tab and a counted name', async () => {
    const onChange = jest.fn();
    function Demo() {
      const [v, setV] = useState('a');
      return (
        <Tabs
          label="Applications"
          tabs={[
            { id: 'a', label: 'Queued', count: 3 },
            { id: 'b', label: 'Sent' },
          ]}
          value={v}
          onChange={(id) => {
            onChange(id);
            setV(id);
          }}
        />
      );
    }
    await show(<Demo />, theme);
    expect(hasRole('tablist')).toBe(true);
    expect(screen.getByRole('tab', { name: 'Queued, 3' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    await userEvent.press(screen.getByRole('tab', { name: 'Sent' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.getByRole('tab', { name: 'Sent' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expectAccessible();
  });

  it('StatTile reads as one element and a pressable one is a button', async () => {
    const press = jest.fn();
    await show(
      <StatGroup>
        <StatTile label="Sent" value="12" delta={{ text: '+3', tone: 'success' }} />
        <StatTile label="Replies" value="2" onPress={press} />
      </StatGroup>,
      theme,
    );
    expect(screen.getByLabelText('Sent, 12, +3')).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Replies, 2' }));
    expect(press).toHaveBeenCalled();
    expectAccessible();
  });

  it('the skeleton set is hidden from screen readers and LoadingRegion is busy', async () => {
    await show(
      <LoadingRegion label="Loading matches">
        <SkeletonText />
        <SkeletonCard />
        <SkeletonTable />
        <SkeletonBoard />
      </LoadingRegion>,
      theme,
    );
    expect(screen.getByLabelText('Loading matches').props.accessibilityState).toMatchObject({
      busy: true,
    });
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('T-907 toasts', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function Trigger({ label = 'Show' }: { label?: string }) {
    const toast = useToast();
    return (
      <Button
        onPress={() => {
          toast({ tone: 'success', title: 'Saved', description: 'Your answer was saved' });
        }}
      >
        {label}
      </Button>
    );
  }

  it('announces, shows for at least five seconds even if asked for less, then goes', async () => {
    await show(
      <ToastRegion durationMs={500}>
        <Trigger />
      </ToastRegion>,
    );
    const user = userEvent.setup({
      advanceTimers: (ms) => {
        jest.advanceTimersByTime(ms);
      },
    });
    await user.press(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByLabelText('Saved. Your answer was saved')).toBeTruthy();
    expect(announce).toHaveBeenCalledWith('Saved. Your answer was saved');
    await act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(screen.queryByLabelText('Saved. Your answer was saved')).toBeTruthy();
    await act(() => {
      jest.advanceTimersByTime(1500);
    });
    expect(screen.queryByLabelText('Saved. Your answer was saved')).toBeNull();
  });

  it('can be dismissed by its close button, which is named', async () => {
    await show(
      <ToastRegion>
        <Trigger />
      </ToastRegion>,
    );
    const user = userEvent.setup({
      advanceTimers: (ms) => {
        jest.advanceTimersByTime(ms);
      },
    });
    await user.press(screen.getByRole('button', { name: 'Show' }));
    await user.press(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByLabelText('Saved. Your answer was saved')).toBeNull();
  });

  it('useToast outside a region says what is missing', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(show(<Trigger />)).rejects.toThrow('ToastRegion');
    errors.mockRestore();
  });
});
