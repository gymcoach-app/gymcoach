// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ExerciseMediaDialog } from './exercise-media-dialog';

describe('ExerciseMediaDialog', () => {
  it('shows the local start and finish frames with source information', async () => {
    const user = userEvent.setup();
    render(
      <ExerciseMediaDialog
        exerciseName="Barbell bench press"
        displayName="Barbell bench press"
        equipmentType="BARBELL"
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'View technique for Barbell bench press' }),
    );
    expect(screen.getByAltText('Barbell bench press starting position')).toBeInTheDocument();
    expect(screen.getByAltText('Barbell bench press finishing position')).toBeInTheDocument();
    expect(screen.getByText(/public domain/i)).toBeInTheDocument();
    expect(screen.getByText(/required equipment: barbell/i)).toBeInTheDocument();
  });

  it('says so instead of a broken image when a frame cannot load, and retries on reopen', async () => {
    const user = userEvent.setup();
    render(
      <ExerciseMediaDialog
        exerciseName="Barbell bench press"
        displayName="Barbell bench press"
        equipmentType="BARBELL"
      />,
    );
    const open = () =>
      user.click(screen.getByRole('button', { name: 'View technique for Barbell bench press' }));

    await open();
    // The live region is there before anything fails, and stays the same node.
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    fireEvent.error(screen.getByAltText('Barbell bench press starting position'));

    expect(screen.queryByAltText('Barbell bench press starting position')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent(/could not load/i);
    // The other frame is untouched; the controls still work.
    expect(screen.getByAltText('Barbell bench press finishing position')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show finishing position' }));
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toBeEmptyDOMElement();

    await user.keyboard('{Escape}');
    await open();
    expect(screen.getByAltText('Barbell bench press starting position')).toBeInTheDocument();
  });

  it('shows the no-media thumbnail when the catalog thumbnail cannot load', () => {
    const { container } = render(
      <ExerciseMediaDialog
        exerciseName="Barbell bench press"
        displayName="Barbell bench press"
        equipmentType="BARBELL"
        compact
      />,
    );
    const thumbnail = container.querySelector('img');
    expect(thumbnail).toHaveAttribute('src', expect.stringContaining('/exercise-media/'));

    fireEvent.error(thumbnail!);

    expect(container.querySelector('img')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'View technique for Barbell bench press' }),
    ).toBeInTheDocument();
  });

  it('marks a close visual substitute as a similar variant', async () => {
    const user = userEvent.setup();
    render(
      <ExerciseMediaDialog
        exerciseName="Bulgarian split squat"
        displayName="Bulgarian split squat"
        equipmentType="DUMBBELL"
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'View technique for Bulgarian split squat' }),
    );
    expect(screen.getByText('Similar variant')).toBeInTheDocument();
  });

  it('offers a Commons search for an unknown custom exercise', async () => {
    const user = userEvent.setup();
    render(
      <ExerciseMediaDialog
        exerciseName="Future custom movement"
        displayName="Future custom movement"
        equipmentType="OTHER"
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'View technique for Future custom movement' }),
    );
    expect(screen.getByRole('link', { name: /search wikimedia commons/i })).toHaveAttribute(
      'href',
      expect.stringContaining('title=Special:MediaSearch'),
    );
  });
});
