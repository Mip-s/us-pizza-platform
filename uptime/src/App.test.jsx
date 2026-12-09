import { render, screen, act, cleanup, waitFor } from '@testing-library/react';
import App from './App';

// Fake supabase-js: one signed-in user, a profiles lookup we control, and a handle on the auth mockListener.
let mockProfileResult;
let mockListener;
const mockProfileCalls = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: { user: { id: 'u1' } } } }),
      onAuthStateChange: (cb) => {
        mockListener = cb;
        return { data: { subscription: { unsubscribe() {} } } };
      },
      signOut: () => Promise.resolve({}),
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => (mockProfileCalls(), Promise.resolve(mockProfileResult)) }) }),
    }),
  }),
}));

beforeEach(() => mockProfileCalls.mockClear());
afterEach(() => cleanup());

test('signed in with no profile row -> redirected to the hub, not a dead end', async () => {
  mockProfileResult = { data: null, error: null };
  const replace = vi.fn();
  const loc = window.location;
  delete window.location;
  window.location = { ...loc, pathname: '/uptime', replace };
  render(<App />);
  expect(await screen.findByText('Go to Operations Hub')).toBeInTheDocument();
  // The redirect runs in an effect, which can land just after the text appears (failed on CI 9/12): wait for it
  await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.stringMatching(/^(\/|https:\/\/us-pizza-operations)/)));
  window.location = loc;
});

test('profile lookup fails -> error screen with Try again', async () => {
  mockProfileResult = { data: null, error: { message: 'network' } };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<App />);
  expect(await screen.findByText(/could not load your access profile/i)).toBeInTheDocument();
  expect(screen.getByText('Try again')).toBeInTheDocument();
});

test('token refresh for the same user does not reload the profile', async () => {
  mockProfileResult = { data: null, error: { message: 'network' } };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<App />);
  await screen.findByText(/could not load your access profile/i);
  const calls = mockProfileCalls.mock.calls.length;
  await act(async () => {
    mockListener('TOKEN_REFRESHED', { user: { id: 'u1' } });
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(mockProfileCalls.mock.calls.length).toBe(calls);
});
