import { View } from '@eltjs/elt-sqlite';

import { sessions } from '../bronze/coding-agent-sessions.ts';
import { destination } from '../destination.ts';

export default new View({
  into: destination,
  name: 'silver_sessions',
  description:
    'Each coding agent session of bronze with the project it ran in and whether it was automated.',
  columns: {
    session_id: 'The session, as bronze sessions names it.',
    project:
      'The name of the folder the session ran in; for a worktree in .claude/worktrees, the name of the folder that holds .claude. NULL for a home folder, and when not known.',
    automated:
      '1 when no person was at the keyboard (claude -p or the Agent SDK), else 0; NULL when not known.',
  },
  // mutex was the folder of zukhruf until 2026-12-06.
  sql: `
      WITH root AS (
        SELECT
          session_id,
          headless,
          CASE
            WHEN instr(cwd, '/.claude/worktrees/') > 0
              THEN substr(cwd, 1, instr(cwd, '/.claude/worktrees/') - 1)
            ELSE cwd
          END AS folder
        FROM "${sessions.name}"
      ),
      placed AS (
        SELECT
          session_id,
          headless,
          folder,
          rtrim(folder, replace(folder, '/', '')) AS parent
        FROM root
      ),
      named AS (
        SELECT
          session_id,
          headless,
          parent,
          substr(folder, length(parent) + 1) AS name
        FROM placed
      )
      SELECT
        session_id,
        CASE
          WHEN name = '' OR parent IN ('/Users/', '/home/') THEN NULL
          WHEN name = 'mutex' THEN 'zukhruf'
          ELSE name
        END AS project,
        headless AS automated
      FROM named
    `,
});
