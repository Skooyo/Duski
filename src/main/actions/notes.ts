import type { PieAction } from './types';

export const notes: PieAction = {
  id: 'notes',
  label: 'Notes',
  icon: '📝',
  async run(ctx) {
    ctx.openNotes();
  },
};
