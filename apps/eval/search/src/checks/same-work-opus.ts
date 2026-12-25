import type { Check } from '@capricious/cli';

import sameWorkOpus from '../judges/same-work-opus.ts';
import sameWorkSonnetCheck from './same-work-sonnet.ts';

// The same pairs and marks as the Sonnet judge: each must pass alone.
export default {
  ...sameWorkSonnetCheck,
  judge: sameWorkOpus,
} satisfies Check;
