// Unit and component tests for the audit trail presentation vocabulary.
//
// AuditTrailView is a leaf module: pure label/tone/href helpers plus the stored
// before/after pair. The components are rendered on their own, without the audit
// page or the API, so the vocabulary and the diff rules are pinned in isolation.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditAction, AuditEntity } from '@custotal/contracts/domain';
import {
  ActionBadge,
  SnapshotPair,
  actionLabel,
  actionTone,
  entityHref,
  entityLabel,
} from './AuditTrailView';

/** jsdom ships neither a clipboard nor `execCommand`; each test installs its own. */
function useClipboard(writeText: (...args: unknown[]) => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

function useExecCommand(command: (id: string) => boolean): void {
  Object.defineProperty(document, 'execCommand', {
    value: command,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

describe('actionTone', () => {
  it.each([
    ['create', 'success'],
    ['update', 'neutral'],
    ['delete', 'danger'],
    ['restore', 'success'],
    ['purge', 'danger'],
    ['stage_move', 'forest'],
    ['complete', 'success'],
    ['reopen', 'warn'],
    ['link_add', 'forest'],
    ['link_remove', 'warn'],
    ['reorder', 'neutral'],
    ['import', 'info'],
    ['login', 'neutral'],
    ['login_failed', 'warn'],
    ['logout', 'neutral'],
    ['password_change', 'neutral'],
    ['password_reset_request', 'warn'],
    ['password_reset', 'neutral'],
    ['invite_accept', 'success'],
  ] as const)('reads %s in the %s tone', (action, tone) => {
    expect(actionTone(action)).toBe(tone);
  });

  it('falls back to neutral for an action the vocabulary does not know', () => {
    expect(actionTone('teleport' as AuditAction)).toBe('neutral');
  });
});

describe('actionLabel', () => {
  it('keeps a single-word verb as it is', () => {
    expect(actionLabel('update')).toBe('update');
  });

  it('reads a underscored code as a verb phrase', () => {
    expect(actionLabel('login_failed')).toBe('login failed');
    expect(actionLabel('stage_move')).toBe('stage move');
    expect(actionLabel('password_reset_request')).toBe('password reset request');
  });
});

describe('entityLabel', () => {
  it.each([
    ['account', 'Account'],
    ['contact', 'Contact'],
    ['interaction', 'Interaction'],
    ['opportunity', 'Deal'],
    ['task', 'Task'],
    ['stage', 'Stage'],
    ['user', 'User'],
    ['import', 'Import'],
    ['auth', 'Sign-in'],
    ['system', 'System'],
  ] as const)('names %s "%s"', (entity, label) => {
    expect(entityLabel(entity)).toBe(label);
  });

  it('falls back to the raw entity name', () => {
    expect(entityLabel('spaceship' as AuditEntity)).toBe('spaceship');
  });
});

describe('entityHref', () => {
  it.each([
    ['account', '/accounts/r-1'],
    ['contact', '/contacts/r-1'],
    ['opportunity', '/opportunities/r-1'],
  ] as const)('links a %s record to its detail page', (entity, href) => {
    expect(entityHref(entity, 'r-1')).toBe(href);
  });

  it('returns null for a record type with no detail page', () => {
    expect(entityHref('task', 'r-1')).toBeNull();
    expect(entityHref('auth', 'r-1')).toBeNull();
  });

  it('returns null when the event recorded no record id', () => {
    expect(entityHref('account', undefined)).toBeNull();
    expect(entityHref('account', '')).toBeNull();
  });
});

describe('ActionBadge', () => {
  it('renders the verb phrase from the vocabulary', () => {
    render(<ActionBadge action="stage_move" />);

    const badge = screen.getByText('stage move');
    expect(badge).toHaveClass('first-letter:uppercase');
    expect(badge).toHaveClass('text-forest');
  });

  it('outlines a neutral action instead of washing it in ink', () => {
    render(<ActionBadge action="update" />);

    const badge = screen.getByText('update');
    expect(badge).toHaveClass('bg-transparent');
    expect(badge).toHaveClass('hairline');
    // The tone's own wash is merged away so the row label stays visible.
    expect(badge).not.toHaveClass('bg-ink/5');
  });

  it('keeps the tone wash for an action that earned a colour', () => {
    render(<ActionBadge action="delete" />);

    const badge = screen.getByText('delete');
    expect(badge).toHaveClass('bg-danger/10');
    expect(badge).not.toHaveClass('bg-transparent');
  });
});

describe('SnapshotPair', () => {
  it('explains a missing snapshot for auth and system events', () => {
    render(<SnapshotPair />);

    expect(screen.getByText(/No record snapshot for this event/)).toBeInTheDocument();
    expect(screen.queryByText('Before')).not.toBeInTheDocument();
  });

  it('shows the one side a delete records and no snapshot on the other', () => {
    render(<SnapshotPair before={{ name: 'Bravo', probability: 50 }} />);

    expect(screen.getByText('Record snapshot')).toBeInTheDocument();
    expect(screen.getByText('Before')).toBeInTheDocument();
    expect(screen.getByText('After')).toBeInTheDocument();
    expect(screen.getByText('name')).toBeInTheDocument();
    expect(screen.getByText('No snapshot.')).toBeInTheDocument();
  });

  it('treats an empty object as no snapshot', () => {
    render(<SnapshotPair before={{}} after={{ name: 'Bravo' }} />);

    expect(screen.getByText('No snapshot.')).toBeInTheDocument();
  });

  it('displays a cleared, absent and nested value readably', () => {
    render(
      <SnapshotPair
        before={{ missing: undefined, cleared: null, nested: { a: 1 } }}
        after={{ name: 'Bravo' }}
      />,
    );

    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByText('null')).toBeInTheDocument();
    expect(screen.getByText('{"a":1}')).toBeInTheDocument();
  });

  it('marks only the values that differ on both sides', () => {
    render(
      <SnapshotPair
        before={{ name: 'Bravo', probability: 50 }}
        after={{ name: 'Bravo', probability: 60, stage: 'proposal' }}
      />,
    );

    const changed = screen.getAllByText('probability').map((dt) => dt.parentElement!);
    expect(changed).toHaveLength(2);
    for (const row of changed) expect(row).toHaveClass('border-warn');

    const unchanged = screen.getAllByText('name').map((dt) => dt.parentElement!);
    for (const row of unchanged) expect(row).toHaveClass('border-transparent');

    // A field the other side never held is an addition, not a change.
    const added = screen.getByText('stage').parentElement!;
    expect(added).toHaveClass('border-transparent');
    expect(added).not.toHaveClass('border-warn');
  });

  it('clamps a value only past the length or newline threshold', () => {
    const atLimit = 'x'.repeat(96);
    render(
      <SnapshotPair before={{ notes: atLimit }} after={{ notes: `${atLimit}\nsecond line` }} />,
    );

    // 96 characters is still short enough to read in place.
    expect(screen.getByText(atLimit)).not.toHaveClass('line-clamp-3');

    const toggles = screen.getAllByRole('button', { name: 'Show more' });
    expect(toggles).toHaveLength(1);

    const longValue = screen.getByText(/second line/);
    expect(longValue).toHaveClass('line-clamp-3');

    fireEvent.click(toggles[0]!);

    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
    expect(longValue).not.toHaveClass('line-clamp-3');
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('copies the pair as indented JSON and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    useClipboard(writeText);
    render(<SnapshotPair before={{ name: 'Bravo' }} after={{ name: 'Charlie' }} />);

    const copy = screen.getByRole('button', { name: 'Copy JSON' });
    expect(copy).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(copy);

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toBe(
      JSON.stringify({ before: { name: 'Bravo' }, after: { name: 'Charlie' } }, null, 2),
    );
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('copies a missing side as null rather than leaving it out', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    useClipboard(writeText);
    render(<SnapshotPair after={{ name: 'Charlie' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(JSON.parse(writeText.mock.calls[0]![0] as string)).toEqual({
      before: null,
      after: { name: 'Charlie' },
    });
  });

  it('returns the copy label to its resting state after the confirmation window', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    useClipboard(writeText);
    const timeout = vi.spyOn(window, 'setTimeout');
    render(<SnapshotPair before={{ name: 'Bravo' }} after={{ name: 'Charlie' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    const scheduled = timeout.mock.calls.find((call) => call[1] === 1600)?.[0] as
      (() => void) | undefined;
    expect(scheduled).toBeTypeOf('function');
    act(() => scheduled!());

    expect(screen.getByRole('button', { name: 'Copy JSON' })).toBeInTheDocument();
  });

  it('falls back to the legacy copy command on a non-secure origin', async () => {
    let legacyPayload: string | null = null;
    const execCommand = vi.fn((command: string) => {
      legacyPayload = document.querySelector('textarea')?.value ?? null;
      return command === 'copy';
    });
    useExecCommand(execCommand);
    render(<SnapshotPair after={{ name: 'Charlie' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));

    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(legacyPayload).toBe(
      JSON.stringify({ before: null, after: { name: 'Charlie' } }, null, 2),
    );
    // The scratch textarea must not survive the copy.
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('reports a failed copy when the clipboard rejects and no fallback exists', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const writeText = vi.fn().mockRejectedValue(new Error('permission denied'));
    useClipboard(writeText);
    Object.defineProperty(document, 'execCommand', { value: undefined, configurable: true });
    render(<SnapshotPair after={{ name: 'Charlie' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));

    expect(await screen.findByRole('button', { name: 'Copy failed' })).toBeInTheDocument();
    expect(errorSpy).toHaveBeenCalledWith('Could not copy the snapshot');
  });

  it('reports a failed copy when the legacy command throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useExecCommand(() => {
      throw new Error('blocked by the browser');
    });
    render(<SnapshotPair after={{ name: 'Charlie' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));

    expect(await screen.findByRole('button', { name: 'Copy failed' })).toBeInTheDocument();
    expect(errorSpy).toHaveBeenCalledWith('Could not copy the snapshot', expect.any(Error));
    expect(errorSpy).toHaveBeenCalledWith('Could not copy the snapshot');
  });
});
