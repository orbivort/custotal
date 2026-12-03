// Component tests for FiltersDisclosure.
//
// The show/hide mechanism is CSS (see the `.filters` block in src/index.css),
// so these tests assert the contract the stylesheet depends on: the toggle is a
// checkbox, the label is bound to it, and the controls live in the body that the
// toggle reveals. A regression in any of those silently breaks the phone layout
// without breaking the desktop one, which is exactly the failure this file is
// here to catch.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FiltersDisclosure } from './FiltersDisclosure';

afterEach(() => cleanup());

function toggle(): HTMLInputElement {
  const el = document.querySelector('.filters-toggle');
  if (!el) throw new Error('No filters toggle rendered');
  return el as HTMLInputElement;
}

function body(): HTMLElement {
  const el = document.querySelector('.filters-body');
  if (!el) throw new Error('No filters body rendered');
  return el as HTMLElement;
}

describe('FiltersDisclosure', () => {
  it('binds the label to the checkbox that drives the disclosure', () => {
    render(
      <FiltersDisclosure activeCount={0}>
        <select aria-label="Status" />
      </FiltersDisclosure>,
    );

    const input = toggle();
    expect(input.type).toBe('checkbox');
    expect(input.checked).toBe(false);

    // The visible affordance is a label, so tapping the text toggles the box
    // without JavaScript.
    const label = screen.getByText('Filters').closest('label');
    expect(label).not.toBeNull();
    expect(label).toHaveAttribute('for', input.id);
    expect(input.id).not.toBe('');
  });

  it('keeps the controls inside the body the toggle reveals', () => {
    render(
      <FiltersDisclosure activeCount={1}>
        <select aria-label="Status" />
        <select aria-label="Owner" />
      </FiltersDisclosure>,
    );

    expect(body()).toContainElement(screen.getByLabelText('Status'));
    expect(body()).toContainElement(screen.getByLabelText('Owner'));
    // `contents` from `sm` up, so the controls rejoin the page's filter row.
    expect(document.querySelector('.filters')).not.toBeNull();
  });

  it('shows the count of active filters only when something is narrowing the list', () => {
    const { unmount } = render(
      <FiltersDisclosure activeCount={2}>
        <select aria-label="Status" />
      </FiltersDisclosure>,
    );
    expect(screen.getByText('2')).toBeInTheDocument();
    unmount();

    render(
      <FiltersDisclosure activeCount={0}>
        <select aria-label="Status" />
      </FiltersDisclosure>,
    );
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('accepts a custom label and hides the toggle from sm up', () => {
    render(
      <FiltersDisclosure activeCount={1} label="Refine">
        <select aria-label="Status" />
      </FiltersDisclosure>,
    );

    const label = screen.getByText('Refine').closest('label');
    // From `sm` up the controls are visible, so a toggle would have nothing to
    // toggle.
    expect(label).toHaveClass('sm:hidden');
    expect(label).toHaveClass('filters-label');
  });
});
