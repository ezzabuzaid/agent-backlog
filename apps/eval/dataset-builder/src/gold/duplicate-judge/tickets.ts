import { hash } from 'node:crypto';

import { GroupRoles } from '@capricious/datasets';
import { RowRule } from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import duplicateGroups from '../../silver/duplicate-groups.ts';
import filedTickets from '../../silver/filed-tickets.ts';
import { duplicatesSides } from './sides/duplicates-sides.ts';

const roles = new GroupRoles({ ...duplicatesSides, groups: duplicateGroups });

// A rule and not a View, since SQLite has no sha256, and the draw needs the
// side before the build gives it. It keeps the texts too: silver_filed_tickets
// searches every recorded command on each read.
// The form of whole is copied to ../duplicates/filed-texts.ts. A fix goes to both.
export default new ComputedDataset({
  into: destination,
  name: 'gold_duplicate_judge_tickets',
  description:
    'Each ticket of silver_filed_tickets as the judge reads it, with the side it is on and its place in the draw of the built pairs, one row for a ticket.',
  from: [filedTickets],
  compute: new RowRule({
    // Raise the number whenever compute changes, so each ticket is made again.
    madeBy: `judge tickets 2, ${roles.rule}`,
    key: {
      name: 'ticket',
      description: 'The id of the ticket, as text.',
      columns: ['item_id'],
    },
    reads: {
      item_id: 'integer',
      title: 'text',
      text: 'text',
      proven: 'integer',
      repository: 'text',
    },
    output: {
      item_id: {
        type: 'integer',
        description: 'The ticket, as silver_filed_tickets names it.',
      },
      proven: {
        type: 'integer',
        description:
          '1 when all of the title and the text is proven to be as filed, as in silver_filed_tickets, else 0.',
      },
      title: {
        type: 'text',
        description: 'The title, as silver_filed_tickets gives it.',
      },
      text: {
        type: 'text',
        description: 'The text, as silver_filed_tickets gives it.',
      },
      heading: {
        type: 'text',
        description:
          'What each text that the judge reads opens with: the name of the ticket’s repository, and an empty line.',
      },
      whole: {
        type: 'text',
        description:
          'The whole ticket as the judge reads it: the heading, the title, an empty line and the text.',
      },
      side: {
        type: 'text',
        description:
          'dev or test: the side of a group whose key is this ticket, by the rule of agent-backlog-duplicates.',
      },
      draw: {
        type: 'text',
        description:
          'The place of the ticket in the draw: the SHA-256 of agent-backlog-duplicates:built: and its id, in hex. The smallest is drawn first.',
      },
    },
    compute: ({ item_id, title, text, proven, repository }) => {
      const heading = `Repository: ${repository}\n\n`;
      return {
        value: {
          item_id,
          proven,
          title,
          text,
          heading,
          whole: `${heading}${title}\n\n${text}`,
          side: roles.assignRole(String(item_id)),
          draw: hash('sha256', `${duplicatesSides.salt}:built:${item_id}`),
        },
      };
    },
  }),
});
