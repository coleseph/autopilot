// T-969 part 4c: what the employer received, and taking the application back, on the phone.
import { screen, userEvent } from '@testing-library/react-native';
import {
  RECEIPT_UNAVAILABLE,
  WITHDRAW_NOTE,
  WITHDRAW_TEXT,
} from '@autopilot/app-client/applications';
import { ApplicationScreen } from './ApplicationScreen';
import { detail, errorOf, id, rig, type Answer } from './testing/rig';

const noop = () => undefined;
const DETAIL = `/v1/applications/${id(1)}`;

const RECEIPT = `${DETAIL}/receipt`;
const WITHDRAW = `${DETAIL}/withdraw`;
const receipt = {
  orgName: 'Company Y',
  jobTitle: 'Role 1',
  sentAt: '2026-12-31T10:00:00.000Z',
  sentBy: 'you',
  sharedFields: ['Full name', 'resume.pdf'],
  openedOn: ['2027-01-02'],
  withdrawnAt: null,
};

describe('What the employer received, and taking it back (T-969)', () => {
  const sent = { status: 200, body: detail('submitted', { hasReceipt: true }) };
  const mount = (r: ReturnType<typeof rig>) =>
    r.mount(<ApplicationScreen applicationId={id(1)} onBack={noop} onNextStep={noop} />);
  const askToWithdraw = async () => {
    await userEvent.press(await screen.findByRole('button', { name: /^Take this/u }));
    expect(screen.getByText(new RegExp(WITHDRAW_NOTE, 'u'))).toBeTruthy();
  };

  it('shows the labels and the days it was opened, and takes it back on a second press', async () => {
    const routes: Record<string, Answer> = {
      [DETAIL]: sent,
      [RECEIPT]: { status: 200, body: receipt },
      [WITHDRAW]: {
        status: 200,
        body: { state: 'withdrawn', withdrawnAt: '2027-01-03T10:00:00.000Z' },
      },
    };
    const r = rig(routes);
    await mount(r);
    expect(await screen.findByText('The company opened it on 2027-01-02.')).toBeTruthy();
    expect(screen.getByText('resume.pdf')).toBeTruthy();
    await askToWithdraw();
    expect(r.calls).not.toContain(WITHDRAW);
    routes[DETAIL] = { status: 200, body: detail('withdrawn', { hasReceipt: true }) };
    routes[RECEIPT] = {
      status: 200,
      body: { ...receipt, withdrawnAt: '2027-01-03T10:00:00.000Z' },
    };
    await userEvent.press(screen.getByRole('button', { name: 'Withdraw application' }));
    expect(await screen.findByText(/^You took it back on 2027-01-03/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Take this/u })).toBeNull();
    expect(r.calls.filter((c) => c === WITHDRAW)).toHaveLength(1);
  });

  it('keeps it on the second question, and words a refusal', async () => {
    const r = rig({
      [DETAIL]: sent,
      [RECEIPT]: { status: 200, body: receipt },
      [WITHDRAW]: { status: 409, body: errorOf('conflict') },
    });
    await mount(r);
    await askToWithdraw();
    await userEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('button', { name: 'Withdraw application' })).toBeNull();
    await askToWithdraw();
    await userEvent.press(screen.getByRole('button', { name: 'Withdraw application' }));
    expect(await screen.findByText(WITHDRAW_TEXT.state)).toBeTruthy();
  });

  it('says so when the receipt cannot be read, and asks for none when nothing was sent', async () => {
    const broken = rig({ [DETAIL]: sent, [RECEIPT]: { status: 500, body: errorOf('internal') } });
    await mount(broken);
    expect(await screen.findByText(RECEIPT_UNAVAILABLE)).toBeTruthy();
    await screen.unmount();
    const none = rig({ [DETAIL]: { status: 200, body: detail('submitted') } });
    await mount(none);
    expect(await screen.findByText('Strength')).toBeTruthy();
    expect(none.calls).toEqual([DETAIL]);
  });
});
