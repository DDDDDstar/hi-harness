import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test(
  'notification preferences persist before collection starts and remain account scoped',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-notification-preferences-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const run = promisify(execFile);
    const binary = join(root, 'check');
    await run(
      'xcrun',
      [
        'swiftc',
        'apps/desktop/native/DesktopCollector.swift',
        'apps/desktop/native/NotificationSubscriptions.swift',
        'tests/desktop/native-notification-preferences.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    const result = await run(binary, [], { signal: t.signal });
    assert.match(result.stdout, /persistence, isolation and logout passed/);
  },
);
