/**
 * T-907 criteria 4 and the touch-target rule (D7, D10): every control exposes a role, a name and its
 * state to screen readers. The walk fails on any pressable with no role or no accessible name, so a
 * new component cannot skip it.
 */
/* eslint-disable max-lines-per-function -- one describe per theme, a case per component */
import { screen, userEvent } from '@testing-library/react-native';
import { hitSlopFor, minTarget } from './accessibility';
import { BUTTON_SM_HEIGHT, Button, ICON_BUTTON_BOX, IconButton } from './button';
import { CloseIcon } from './icons';
import { Cluster, Grid, Page, PageHeader, Section, Stack, gridColumns } from './layout';
import { EmptyState, ErrorState, LoadingState, Skeleton } from './states';
import { Badge, Card } from './surfaces';
import { Text } from './text';
import { expectAccessible, find, show, textOf, type HostNode } from './test-support';

describe.each(['light', 'dark'] as const)('T-907 components in the %s theme', (theme) => {
  it('Button exposes role, name and state, and fires on press', async () => {
    const onPress = jest.fn();
    await show(
      <Stack>
        <Button onPress={onPress}>Save</Button>
        <Button variant="secondary" onPress={onPress}>
          Cancel
        </Button>
        <Button variant="danger" onPress={onPress}>
          Delete
        </Button>
        <Button variant="ghost" size="sm" onPress={onPress}>
          More
        </Button>
      </Stack>,
      theme,
    );
    expectAccessible();
    await userEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('a pending Button is busy and disabled but keeps its name', async () => {
    const onPress = jest.fn();
    await show(
      <Button pending onPress={onPress}>
        Saving
      </Button>,
      theme,
    );
    const b = screen.getByRole('button', { name: 'Saving' });
    expect(b.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await userEvent.press(b);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('a disabled Button says so to screen readers', async () => {
    await show(
      <Button disabled onPress={jest.fn()}>
        Send
      </Button>,
      theme,
    );
    expect(screen.getByRole('button', { name: 'Send' }).props.accessibilityState).toMatchObject({
      disabled: true,
    });
  });

  it('IconButton is named by its label alone', async () => {
    const onPress = jest.fn();
    await show(<IconButton label="Close" icon={<CloseIcon />} onPress={onPress} />, theme);
    expectAccessible();
    await userEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(onPress).toHaveBeenCalled();
  });

  it('states announce themselves and the retry is a named button', async () => {
    const retry = jest.fn();
    await show(
      <Stack>
        <LoadingState />
        <EmptyState title="No matches yet" description="Matches appear here." />
        <ErrorState onRetry={retry} reference="ab12" />
      </Stack>,
      theme,
    );
    expect(screen.getByLabelText('Loading').props.accessibilityState).toMatchObject({ busy: true });
    expect(
      find(screen.root as unknown as HostNode, (n) => n.props.accessibilityRole === 'alert'),
    ).toBe(true);
    expect(screen.getAllByRole('header')).toHaveLength(2);
    expectAccessible();
    await userEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    expect(screen.getByText('Reference: ab12')).toBeTruthy();
  });

  it('an error state never shows an exception message', async () => {
    await show(<ErrorState />, theme);
    expect(screen.queryByText(/Error:|at .*\(.*:\d+/u)).toBeNull();
  });

  it('skeletons are hidden from screen readers', async () => {
    await show(<Skeleton />, theme);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.root?.props.accessible).toBeFalsy();
  });

  it('layout gives headers and renders its children', async () => {
    await show(
      <Page>
        <PageHeader title="Matches" description="Fresh today" onBack={jest.fn()} />
        <Section title="Queue" description="Waiting for you">
          <Cluster>
            <Badge tone="success">Ready</Badge>
            <Badge tone="attention">Needs you</Badge>
          </Cluster>
          <Card>
            <Text>Staff engineer at Acme</Text>
          </Card>
          <Grid>
            <Text>one</Text>
            <Text>two</Text>
            <Text>three</Text>
          </Grid>
        </Section>
      </Page>,
      theme,
    );
    expect(screen.getAllByRole('header').map((h) => textOf(h))).toEqual(['Matches', 'Queue']);
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
    expect(screen.getByText('three')).toBeTruthy();
    expectAccessible();
  });
});

describe('T-907 touch targets (D7)', () => {
  it.each(['ios', 'android'] as const)(
    'the small Button and the IconButton reach the %s minimum with their hit slop',
    (os) => {
      const sm = hitSlopFor(minTarget(os), BUTTON_SM_HEIGHT, os);
      expect(BUTTON_SM_HEIGHT + sm.top + sm.bottom).toBeGreaterThanOrEqual(minTarget(os));
      const icon = hitSlopFor(ICON_BUTTON_BOX, ICON_BUTTON_BOX, os);
      expect(ICON_BUTTON_BOX + icon.left + icon.right).toBeGreaterThanOrEqual(minTarget(os));
      expect(ICON_BUTTON_BOX + icon.top + icon.bottom).toBeGreaterThanOrEqual(minTarget(os));
    },
  );
});

describe('Grid columns', () => {
  it('is one column on a phone and wraps on a tablet', () => {
    expect(gridColumns(390, 192)).toBe(1);
    expect(gridColumns(599, 192)).toBe(1);
    expect(gridColumns(834, 192)).toBe(4);
    expect(gridColumns(834, 320)).toBe(2);
  });
});
