import { render, screen } from '@testing-library/react-native';
import Index from '../app/index';

describe('root screen (T-903 smoke)', () => {
  it('renders the product name as a header', async () => {
    await render(<Index />);
    expect(screen.getByRole('header')).toHaveTextContent('Autopilot');
  });
});
