import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CaveatNoticePill } from './CaveatNoticePill';

describe('CaveatNoticePill', () => {
  it('opens a speech-bubble popover with triangular arrow and closes on Escape', () => {
    render(
      <CaveatNoticePill
        label="Decision Protocol"
        title="Municipal Decision-Support Protocol"
        message="Advisory outputs only. Zero automated signal actuation."
      />
    );

    const trigger = screen.getByRole('button', { name: /Decision Protocol/i });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /Municipal Decision-Support Protocol/i });
    expect(dialog).toBeInTheDocument();
    expect(dialog.querySelector('.caveat-popover-arrow')).not.toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: /Municipal Decision-Support Protocol/i })
    ).not.toBeInTheDocument();
  });
});
