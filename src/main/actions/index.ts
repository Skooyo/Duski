import { askArea } from './ask-area';
import { askText } from './ask-text';
import { chat } from './chat';
import { notes } from './notes';
import { translateRegion } from './translate-region';
import { translateSelection } from './translate-selection';
import type { PieAction } from './types';

/** Pie order = number keys 1..8. Add a feature: create one file in this folder and add it here. */
export const actions: PieAction[] = [chat, translateSelection, translateRegion, notes, askText, askArea];
