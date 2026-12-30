/**
 * T-956 ask once on the phone: a needs-you question that offers what it may be asking sends the
 * picked one through the same call web uses, and nothing is picked for the person.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { TodayScreen } from './TodayScreen';
import { fieldItem, id, insights, makeApi, page, renderWithData, type Api } from './rig';

const NOW = new Date('2026-12-19T12:00:00.000Z');
const resolved = (n: number, resolution: string, outcome: string) => ({
  itemId: id(n),
  applicationId: id(n + 100),
  resolution,
  outcome,
});

async function mount(setup: (api: Api) => void = () => {}) {
  const { api, transport } = makeApi();
  api.answer('GET /v1/needs-you', page([]));
  api.answer('GET /v1/applications', page([]));
  api.answer('GET /v1/insights', insights);
  setup(api);
  await renderWithData(<TodayScreen open={() => undefined} now={() => NOW} />, api, transport);
  return api;
}

const posts = (api: Api) => api.seen.filter((s) => s.key.startsWith('POST'));

describe('Today: saying what a needs-you question asks', () => {
  it('T-956: a question that offers what it may be asking sends the picked one, and nothing until one is picked', async () => {
    const api = await mount((a) => {
      a.answer(
        'GET /v1/needs-you',
        page([
          fieldItem(1, {
            canSave: false,
            mappingChoices: [
              { intentKey: 'work_authorization', label: 'Authorized to work' },
              { intentKey: 'sponsorship_required', label: 'Requires visa sponsorship' },
            ],
          }),
        ]),
      );
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'done', 'none'));
    });
    const submit = await screen.findByRole('button', { name: 'This is what it asks' });
    expect(submit.props['accessibilityState']).toMatchObject({ disabled: true });
    await fireEvent.press(submit);
    expect(posts(api)).toHaveLength(0);
    await fireEvent.press(screen.getByText('Authorized to work'));
    await fireEvent.press(screen.getByRole('button', { name: 'This is what it asks' }));
    await waitFor(() => {
      expect(posts(api)).toHaveLength(1);
    });
    expect(posts(api)[0]?.body).toEqual({
      action: 'confirm_mapping',
      intentKey: 'work_authorization',
    });
  });

  it('T-956: an item with nothing to pick shows no such choice', async () => {
    await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1)]));
    });
    await screen.findByLabelText('Your answer, required');
    expect(screen.queryByText('This is what it asks')).toBeNull();
  });
});
