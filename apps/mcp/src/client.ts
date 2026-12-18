/**
 * The error types every layer reports through, and the version helpers that
 * decide which environment an install belongs to.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { version: packageVersion } = require('../package.json') as { version: string };

/**
 * A staging build is identified by its npm version, which decides the dist-tag
 * `init` registers.
 */
const isStagingVersion = (version: string): boolean => version.includes('-staging.');

export { isStagingVersion, packageVersion };

/**
 * `reconnectNeeded`: a token that expired or was revoked is the user's to fix;
 * nothing else is.
 */
export class GraphError extends Error {
  constructor(
    message: string,
    readonly reconnectNeeded: boolean,
  ) {
    super(message);
    this.name = 'GraphError';
  }
}

/**
 * A 403 meaning the token was never granted that scope. Permanent until the
 * user reconnects, since a refresh token keeps the scopes it was granted with.
 * `optional` is the caller's claim that it can answer without it.
 */
export class ScopeError extends GraphError {
  constructor(
    message: string,
    readonly capability: string,
    readonly optional: boolean,
  ) {
    super(message, !optional);
    this.name = 'ScopeError';
  }
}

/**
 * Google stopping a call until a person approves it, which nobody is there to
 * do. Its own type so a caller cannot take it for an empty answer: mail that
 * could not be read is not mail that does not exist.
 */
export class ApprovalNeededError extends GraphError {
  constructor(readonly tool: string, api: string, effect: 'read' | 'write') {
    super(
      effect === 'read'
        ? `${api} wants a person to approve this read before it answers, and artist-mcp ` +
            'cannot ask them. Nothing was read, so do not report it as empty: say it ' +
            'could not be checked.'
        : `${api} wants a person to approve this change, and artist-mcp cannot ask them. ` +
            'Nothing was changed. It can be done in Google Calendar.',
      false,
    );
    this.name = 'ApprovalNeededError';
  }
}
