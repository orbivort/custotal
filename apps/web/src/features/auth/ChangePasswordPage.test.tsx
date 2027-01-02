// Component tests for ChangePasswordPage (forced credential rotation):
// validation, API mapping, and the post-change sign-out flow.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import ChangePasswordPage from './ChangePasswordPage';

const h = vi.hoisted(() => ({
  changePassword: vi.fn(),
  logout: vi.fn(),
  user: undefined as { authMethod?: string } | undefined,
}));

vi.mock('./authApi', () => ({ changePassword: h.changePassword }));
vi.mock('./SessionContext', () => ({
  useSession: () => ({ user: h.user, logout: h.logout }),
}));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/change-password']}>
      <Routes>
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route path="/" element={<p>home page</p>} />
        <Route path="/login" element={<p>login page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ChangePasswordPage', () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    h.user = { authMethod: 'local' };
    h.changePassword.mockResolvedValue(undefined);
    h.logout.mockResolvedValue(undefined);
  });

  it('redirects SSO accounts away from the password form', () => {
    h.user = { authMethod: 'sso' };

    renderPage();

    expect(screen.getByText('home page')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^New password/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update password' })).not.toBeInTheDocument();
  });

  it('submits the current and new password', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^Temporary password/), 'temp-pass-1');
    await user.type(screen.getByLabelText(/^New password/), 'long-enough-1');
    await user.type(screen.getByLabelText(/^Confirm new password/), 'long-enough-1');
    await user.click(screen.getByRole('button', { name: 'Update password' }));

    await waitFor(() =>
      expect(h.changePassword).toHaveBeenCalledWith('temp-pass-1', 'long-enough-1'),
    );
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(/password has been updated/i);
  });

  it('validates length and confirmation before calling the API', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^Temporary password/), 'temp-pass-1');
    await user.type(screen.getByLabelText(/^New password/), 'short');
    await user.type(screen.getByLabelText(/^Confirm new password/), 'different');
    await user.click(screen.getByRole('button', { name: 'Update password' }));

    expect(screen.getByText('Password must be at least 8 characters.')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
    // The cursor lands on the first field that failed, so the message is
    // announced through that field's own description.
    expect(screen.getByLabelText(/^New password/)).toHaveFocus();
    expect(h.changePassword).not.toHaveBeenCalled();
  });

  it('puts the cursor on the temporary password when the form is empty', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Update password' }));

    expect(screen.getByLabelText(/^Temporary password/)).toHaveFocus();
  });

  it('maps server validation errors onto the fields and focuses the alert', async () => {
    const user = userEvent.setup();
    h.changePassword.mockRejectedValueOnce(
      new ApiError('validation', 'Please correct the highlighted fields.', [
        { field: 'currentPassword', message: 'Your current password is incorrect.' },
      ]),
    );
    renderPage();

    await user.type(screen.getByLabelText(/^Temporary password/), 'wrong-pass');
    await user.type(screen.getByLabelText(/^New password/), 'long-enough-1');
    await user.type(screen.getByLabelText(/^Confirm new password/), 'long-enough-1');
    await user.click(screen.getByRole('button', { name: 'Update password' }));

    expect(await screen.findByText('Your current password is incorrect.')).toBeInTheDocument();
    // A rejection is only written down in the banner, so the banner takes the
    // cursor: left on the submit button, a keyboard user would have to walk
    // backwards through the form to find out why nothing happened.
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });

  it('signs out and returns to login after a successful change', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^Temporary password/), 'temp-pass-1');
    await user.type(screen.getByLabelText(/^New password/), 'long-enough-1');
    await user.type(screen.getByLabelText(/^Confirm new password/), 'long-enough-1');
    await user.click(screen.getByRole('button', { name: 'Update password' }));
    await screen.findByRole('status');

    // The intro must stop instructing a user who has already done the task.
    expect(screen.getByText(/other sessions have been signed out/i)).toBeInTheDocument();
    expect(screen.queryByText(/Set a new one to continue/i)).not.toBeInTheDocument();
    // The submit button unmounts with the form; the confirmation's action takes
    // focus so the flow does not restart from the top of the shell.
    expect(screen.getByRole('button', { name: 'Go to sign in' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Go to sign in' }));

    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('login page')).toBeInTheDocument();
  });
});
