import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mkdtemp as mk, writeFile } from 'node:fs/promises';
import { PROVIDERS, accessTokenFor, readGoogleClientFile, resolveGoogleClient } from '../dist/oauth.js';
import { readProvider, saveProvider } from '../dist/tokens.js';

const withTempStore = async (body) => {
  const dir = await mkdtemp(join(tmpdir(), 'artist-mcp-oauth-'));
  process.env.ARTIST_MCP_TOKENS = join(dir, 'tokens.json');
  const realFetch = globalThis.fetch;
  try {
    await body();
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.ARTIST_MCP_TOKENS;
  }
};

/** Stands in for the token endpoint, recording what was sent to it. */
const stubToken = (status, payload) => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), form: Object.fromEntries(new URLSearchParams(init.body)) });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return calls;
};

const stored = {
  refreshToken: 'original',
  scope: 'offline_access Notes.Read',
  connectedAt: '2026-08-14T00:00:00.000Z',
};

test('offline_access is requested, or Microsoft returns no refresh token at all', () => {
  assert.match(PROVIDERS.microsoft.scope, /offline_access/);
});

test('Google asks for offline access and forces consent, or no refresh token comes back', () => {
  assert.equal(PROVIDERS.google.extraAuthParams.access_type, 'offline');
  assert.equal(PROVIDERS.google.extraAuthParams.prompt, 'consent');
});

/** Kept in step with the SCOPES list in the web app's Google route. */
test('Google asks for events only, not the whole calendar', () => {
  assert.match(PROVIDERS.google.scope, /calendar\.events\.readonly/);
  assert.doesNotMatch(PROVIDERS.google.scope, /auth\/calendar\.readonly/);
});

test('a rotated refresh token is stored before the access token is returned', async () => {
  await withTempStore(async () => {
    await saveProvider('microsoft', stored);
    stubToken(200, { access_token: 'access-one', refresh_token: 'rotated' });

    const token = await accessTokenFor('microsoft');

    assert.equal(token, 'access-one');
    const after = await readProvider('microsoft');
    assert.equal(after.refreshToken, 'rotated');
    // Rotation must not disturb what the user sees about the connection.
    assert.equal(after.connectedAt, stored.connectedAt);
  });
});

/** Google returns no refresh token on an ordinary refresh and keeps the original valid. */
test('a reused refresh token is left alone', async () => {
  await withTempStore(async () => {
    await saveProvider('google', { ...stored, clientId: 'own-id', clientSecret: 'cached-secret' });
    stubToken(200, { access_token: 'access-two' });

    assert.equal(await accessTokenFor('google'), 'access-two');
    assert.equal((await readProvider('google')).refreshToken, 'original');
  });
});

test('an expired or revoked token asks for a reconnect', async () => {
  await withTempStore(async () => {
    await saveProvider('google', { ...stored, clientId: 'own-id', clientSecret: 'cached-secret' });
    stubToken(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });

    await assert.rejects(() => accessTokenFor('google'), (err) => {
      assert.equal(err.reconnectNeeded, true);
      assert.match(err.message, /expired or revoked/);
      return true;
    });
  });
});

/**
 * Anything that is not invalid_grant is ours or the provider's to fix. Telling
 * the user to reconnect there sends them round a loop that never closes.
 */
test('a server-side failure does not tell the user to reconnect', async () => {
  await withTempStore(async () => {
    // Cached, so this exercises the token exchange rather than the config fetch.
    await saveProvider('google', { ...stored, clientId: 'own-id', clientSecret: 'cached-secret' });
    const calls = stubToken(500, { error: 'internal_failure' });

    await assert.rejects(() => accessTokenFor('google'), (err) => {
      assert.equal(err.reconnectNeeded, false);
      return true;
    });

    assert.equal(calls[0].url, PROVIDERS.google.token);
  });
});

/** Each install brings its own Google client; none is shipped. */
test('no Google client id or secret is compiled into the package', async () => {
  const source = await readFile(new URL('../dist/oauth.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /GOCSPX-/, 'a Google client secret is present in the built output');
  assert.doesNotMatch(source, /apps\.googleusercontent\.com/, 'a Google client id is built in');
  assert.doesNotMatch(source, /vercel\.app|client-config/, 'the package calls a web app');
});

test('a refresh uses the client the connection was made with', async () => {
  await withTempStore(async () => {
    await saveProvider('google', { ...stored, clientId: 'own-id', clientSecret: 'cached-secret' });
    const calls = stubToken(200, { access_token: 'access-three' });

    assert.equal(await accessTokenFor('google'), 'access-three');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, PROVIDERS.google.token);
    assert.equal(calls[0].form.client_id, 'own-id');
    assert.equal(calls[0].form.client_secret, 'cached-secret');
  });
});

test('a connection made with the old shared client asks for a reconnect with your own', async () => {
  await withTempStore(async () => {
    await saveProvider('google', { ...stored, clientSecret: 'old-shared' });
    const calls = stubToken(200, { access_token: 'never' });

    await assert.rejects(() => accessTokenFor('google'), (err) => {
      assert.equal(err.reconnectNeeded, true);
      assert.match(err.message, /--client/);
      return true;
    });
    assert.equal(calls.length, 0);
  });
});

test('a downloaded Desktop client file is read, anything else refused', async () => {
  const dir = await mk(join(tmpdir(), 'artist-mcp-client-'));
  const good = join(dir, 'desktop.json');
  await writeFile(good, JSON.stringify({ installed: { client_id: 'id', client_secret: 's' } }));
  assert.deepEqual(await readGoogleClientFile(good), { clientId: 'id', clientSecret: 's' });

  const web = join(dir, 'web.json');
  await writeFile(web, JSON.stringify({ web: { client_id: 'id', client_secret: 's' } }));
  await assert.rejects(() => readGoogleClientFile(web), /Desktop app/);
});

test('with no Google client anywhere, connecting points at the guide', async () => {
  delete process.env.ARTIST_MCP_GOOGLE_CLIENT_ID;
  delete process.env.ARTIST_MCP_GOOGLE_CLIENT_SECRET;
  await assert.rejects(() => resolveGoogleClient(), /google-client\.md/);
});

test('Microsoft never sends a client secret', async () => {
  await withTempStore(async () => {
    await saveProvider('microsoft', stored);
    const calls = stubToken(200, { access_token: 'access-four' });

    await accessTokenFor('microsoft');

    assert.equal(calls[0].form.client_secret, undefined);
  });
});

test('a provider that was never connected names the command that fixes it', async () => {
  await withTempStore(async () => {
    await assert.rejects(() => accessTokenFor('microsoft'), (err) => {
      assert.equal(err.reconnectNeeded, true);
      assert.match(err.message, /artist-mcp connect microsoft/);
      return true;
    });
  });
});


/**
 * The bug this prevents is silent and delayed. A refresh asking for more than
 * the grant carries is rejected, so refreshing with whatever the current build
 * would ask for breaks every connection made before a scope was added — an hour
 * later, inside a session, far from the change that caused it. What the
 * connection actually carries is the only safe thing to send.
 */
test('a refresh asks for the scope this connection has, not the one this build wants', async () => {
  await withTempStore(async () => {
    // Two scopes: a Google connection made before calendar.calendarlist.readonly
    // was added to the product.
    await saveProvider('google', {
      refreshToken: 'original',
      scope:
        'https://www.googleapis.com/auth/gmail.readonly ' +
        'https://www.googleapis.com/auth/calendar.events.readonly',
      connectedAt: '2026-08-14T00:00:00.000Z',
      clientId: 'own-id',
      clientSecret: 'secret',
    });

    const calls = stubToken(200, { access_token: 'access-one' });
    await accessTokenFor('google');

    const sent = calls[0].form.scope.split(' ');
    assert.equal(sent.includes('https://www.googleapis.com/auth/calendar.calendarlist.readonly'), false);
    assert.deepEqual(sent.sort(), [
      'https://www.googleapis.com/auth/calendar.events.readonly',
      'https://www.googleapis.com/auth/gmail.readonly',
    ]);
  });
});

test('a refresh never smuggles in a write scope the user did not grant', async () => {
  await withTempStore(async () => {
    await saveProvider('google', {
      refreshToken: 'original',
      scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
      connectedAt: '2026-08-14T00:00:00.000Z',
      clientId: 'own-id',
      clientSecret: 'secret',
    });
    const calls = stubToken(200, { access_token: 'a' });
    await accessTokenFor('google');
    assert.doesNotMatch(calls[0].form.scope, /calendar\.events(\s|$)/);
  });
});
