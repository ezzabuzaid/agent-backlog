import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { z } from 'zod';

import duplicates from './gold/duplicates/duplicates.ts';
import search from './gold/search/search.ts';

// The address and the admin of compose.dev.yml.
const hub = 'http://127.0.0.1:18182';
const admin = { username: 'ezzabuzaid', password: 'dataset-hub-local' };

async function post(
  path: string,
  body: unknown,
  headers: Readonly<Record<string, string>>,
): Promise<Response> {
  const response = await fetch(`${hub}/api/hangar/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      `${path} answered ${response.status}: ${await response.text()}`,
    );
  return response;
}

// Hangar takes no token from its configuration, so each upload makes one.
const session = await post('/auth/login', admin, {});
const { csrf_token } = z
  .object({ csrf_token: z.string() })
  .parse(await session.json());
const created = await post(
  '/me/tokens',
  {
    name: 'stage',
    scope: 'write',
    expires_at: Temporal.Now.instant().add({ hours: 1 }).toString(),
  },
  {
    cookie: session.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';', 1)[0])
      .join('; '),
    'x-csrf-token': csrf_token,
  },
);
const { secret } = z.object({ secret: z.string() }).parse(await created.json());

for (const { repo, output } of [search, duplicates]) {
  const { stdout } = await promisify(execFile)(
    'hf',
    [
      'upload',
      repo,
      output,
      '.',
      '--repo-type',
      'dataset',
      '--no-private',
      '--delete',
      '*',
      '--format',
      'quiet',
    ],
    { env: { ...process.env, HF_ENDPOINT: hub, HF_TOKEN: secret } },
  );
  console.log(stdout.trim());
}
