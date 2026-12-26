import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { judgeBatch, standInHost } from '../src/testing/judge-batch.ts';
import { batchIn } from '../src/testing/stand-in-claude.ts';

const OFF = '{"oauthAccount":{"hasExtraUsageEnabled":false}}';
const ON = '{"oauthAccount":{"hasExtraUsageEnabled":true}}';

/**
 * How a send ends when `place` says where Claude Code keeps its files, in a
 * folder that holds `files`: the reason why it was refused, or its output,
 * which names the folder of credentials that Claude Code heard of.
 */
async function outcome(
  files: Readonly<Record<string, string>>,
  place: (folder: string) => NodeJS.ProcessEnv,
): Promise<unknown> {
  await using folder = await new TemporaryFiles().directory('login-', {
    files,
  });
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `reply(JSON.stringify({ rationale: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? 'none', score: 1 }));`,
    ),
    undefined,
    batchIn({
      ...process.env,
      CLAUDE_CONFIG_DIR: undefined,
      ...place(folder.path),
    }),
  );
  const [end] = await Promise.allSettled([send([{ id: 'a', prompt: '1' }])]);
  if (end.status === 'rejected')
    return String(end.reason).replaceAll(`${folder.path}/`, '');
  const [result] = end.value;
  return result?.status === 'succeeded' && result.output;
}

/** The output of a send whose Claude Code heard of no folder of credentials. */
const asked = { rationale: 'none', score: 1 };
const isOn = (path: string) =>
  `ModelCallError: The Claude login of this machine has paid extra usage on (${path}): a run past the plan limit would be billed. Switch it off at https://claude.ai/settings/usage, then sign in again with "claude auth login".`;
const cannotTell = (why: string) =>
  `ModelCallError: Cannot tell whether the Claude login of this machine has paid extra usage on: ${why}.`;

test('the record that counts is the one that Claude Code reads', async () => {
  const homeIsOn = { 'home/.claude.json': ON, 'named/.claude.json': OFF };

  assert.deepEqual(
    {
      home: await outcome(homeIsOn, (folder) => ({
        HOME: join(folder, 'home'),
      })),
      emptyName: await outcome(homeIsOn, (folder) => ({
        HOME: join(folder, 'home'),
        CLAUDE_CONFIG_DIR: '',
      })),
      named: await outcome(homeIsOn, (folder) => ({
        HOME: join(folder, 'home'),
        CLAUDE_CONFIG_DIR: join(folder, 'named'),
      })),
      oldInNamed: await outcome(
        { 'named/.claude.json': OFF, 'named/.config.json': ON },
        (folder) => ({ CLAUDE_CONFIG_DIR: join(folder, 'named') }),
      ),
      oldInHome: await outcome(
        { 'home/.claude.json': OFF, 'home/.claude/.config.json': ON },
        (folder) => ({ HOME: join(folder, 'home') }),
      ),
    },
    {
      home: isOn('home/.claude.json'),
      emptyName: isOn('home/.claude.json'),
      named: asked,
      oldInNamed: isOn('named/.config.json'),
      oldInHome: isOn('home/.claude/.config.json'),
    },
  );
});

test('a login whose record cannot be told is refused', async () => {
  const withSettings = (settings: string) =>
    outcome(
      { 'named/.claude.json': OFF, 'named/settings.json': settings },
      (folder) => ({ CLAUDE_CONFIG_DIR: join(folder, 'named') }),
    );
  const moved = cannotTell(
    'named/settings.json names CLAUDE_CONFIG_DIR, CLAUDE_SECURESTORAGE_CONFIG_DIR or HOME. Correct that file',
  );
  const relative = cannotTell(
    'relative/.claude.json is not an absolute path. Name CLAUDE_CONFIG_DIR and HOME in full',
  );

  assert.deepEqual(
    {
      folder: await withSettings('{"env":{"CLAUDE_CONFIG_DIR":"/elsewhere"}}'),
      home: await withSettings('{"env":{"HOME":"/elsewhere"}}'),
      credentials: await withSettings(
        '{"env":{"CLAUDE_SECURESTORAGE_CONFIG_DIR":"/elsewhere"}}',
      ),
      notJson: await withSettings('person@example.com'),
      relativeFolder: await outcome({}, () => ({
        CLAUDE_CONFIG_DIR: 'relative',
      })),
      relativeHome: await outcome({}, () => ({ HOME: 'relative' })),
    },
    {
      folder: moved,
      home: moved,
      credentials: moved,
      notJson: cannotTell('named/settings.json is not JSON. Correct that file'),
      relativeFolder: relative,
      relativeHome: relative,
    },
  );
});

test('settings that move no file are no reason to refuse, and Claude Code hears of no other folder of credentials', async () => {
  const heard = await outcome(
    {
      'named/.claude.json': OFF,
      'named/settings.json':
        '{"model":"opus","env":{"ANTHROPIC_BASE_URL":"http://pool"}}',
    },
    (folder) => ({
      CLAUDE_CONFIG_DIR: join(folder, 'named'),
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '/elsewhere',
    }),
  );

  assert.deepEqual(heard, asked);
});
