// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { describe, expect, it } from 'vitest';
import { Toaster } from './sonner';

// vitest.setup.ts removes the stylesheet sonner adds on import (issue #593):
// jsdom matched its 97 rules on every getComputedStyle call of every component
// test that loads sonner. These tests use the real module.
describe('sonner in the test environment', () => {
  it('leaves no stylesheet in the document', () => {
    expect(document.styleSheets).toHaveLength(0);
  });

  it('still renders a toast in a <Toaster>', async () => {
    // jsdom has no matchMedia; the Toaster reads the color scheme with it.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
      }),
    });
    render(<Toaster />);
    act(() => {
      toast.success('Saved');
    });
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });
});
