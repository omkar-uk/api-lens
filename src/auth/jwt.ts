/**
 * auth/jwt.ts — JWT Bearer Authentication for Salesforce
 *
 * This module handles the "log in" part of the validation pipeline.
 * It encapsulates all the cryptographic and HTTP details so
 * the validateCommand doesn't need to know how auth works.
 *
 * Design intuition: The validate function treats this as a black box
 * that returns { accessToken, instanceUrl }. It doesn't care about
 * JWK, JOSE, or token endpoints — it just needs credentials.
 *
 * Note on private key format: The `privateKey` in `AuthOptions` should be
 * an RSA private key in PEM format. This module supports both PKCS#1
 * (-----BEGIN RSA PRIVATE KEY-----) and PKCS#8 (-----BEGIN PRIVATE KEY-----)
 * formats via Node.js's `createPrivateKey`.
 */

import { createPrivateKey } from 'crypto'; // Node.js crypto for PEM key parsing
import { SignJWT } from 'jose'; // Jose library v6 for JWT signing
import { z } from 'zod';
import { redactSecrets } from '../report/sanitize.js';

// ---------------------------------------------------------------------------
// Configuration Types
// ---------------------------------------------------------------------------

/**
 * Authentication options passed from validateCommand or CLI.
 *
 * In CI: these come from environment variables.
 * Locally: could come from a config file or .env.
 */
interface AuthOptions {
  consumerKey: string; // Your Connected App's Consumer Key
  username: string; // Integration user's Salesforce username
  privateKey: string; // The private key (PEM format) as a string
  // Optional: certificate fingerprint for mutual TLS, or Salesforce will verify itself
  loginUrl?: string; // e.g. 'https://test.salesforce.com' or 'https://login.salesforce.com'
}

/**
 * Credentials returned to the caller (validateCommand).
 *
 * These are short-lived and used only for the duration of one validation run.
 * Zod schema is the single source of truth; the TypeScript type is inferred.
 */
const AuthCredentialsSchema = z.object({
  accessToken: z.string(), // Bearer token for API calls
  instanceUrl: z.string(), // Base URL like https://myorg--test.my.salesforce.com
  tokenType: z.string().default('Bearer'), // Usually "Bearer"; token responses may omit it
  expiresIn: z.number().default(3600), // Seconds until token expires (typically 3600)
});

type AuthCredentials = z.infer<typeof AuthCredentialsSchema>;

// ---------------------------------------------------------------------------
// Core: Build the JWT (JSON Web Token)
// ---------------------------------------------------------------------------

/**
 * Builds and signs the JWT (the "assertion" Salesforce will verify).
 *
 * Salesforce JWT flow requires specific claims:
 * - iss: Your Connected App's Consumer Key (proves who you are)
 * - sub: Your integration user's username (who the token is for)
 * - aud: The token endpoint URL (always 'https://login.salesforce.com')
 * - exp: Expiration time (Unix timestamp — when this token stops working)
 * - iat: Issued-at time (when this token was created)
 *
 * Node's `createPrivateKey` parses the PEM (PKCS#1 or PKCS#8), then jose
 * signs the payload with RS256 using that key.
 */
async function buildJwtPayload(
  options: Omit<AuthOptions, 'privateKey'> & { privateKey: string }
): Promise<string> {
  // Calculate expiration: 1 hour from now (Salesforce JWTs are short-lived)
  const expiresInSeconds = 3600;
  const now = Math.floor(Date.now() / 1000); // Current time as Unix seconds
  const exp = now + expiresInSeconds; // When it expires

  // The payload (claims) the JWT will carry:
  const payload = {
    iss: options.consumerKey, // Your Connected App's Consumer Key
    sub: options.username, // Your integration user's username
    aud: options.loginUrl || 'https://login.salesforce.com', // Token endpoint
    exp, // Expiration time
    iat: now, // Issued-at time
  };

  // Step 1: Parse the PEM private key using Node.js crypto
  // This handles both PKCS#1 (RSA PRIVATE KEY) and PKCS#8 (PRIVATE KEY) formats
  const cryptoKey = createPrivateKey(options.privateKey);

  // Step 2: Create and sign the JWT using jose's SignJWT class
  // setProtectedHeader sets the algorithm in the JWT header
  const signedJwt = await new SignJWT(payload).setProtectedHeader({ alg: 'RS256' }).sign(cryptoKey);

  return signedJwt; // Returns a long string like: eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...
}

// ---------------------------------------------------------------------------
// Core: Exchange JWT for Access Token
// ---------------------------------------------------------------------------

/**
 * POSTs the signed JWT to Salesforce's token endpoint.
 *
 * This is the crucial step: Salesforce validates the JWT signature,
 * checks the claims (iss, sub, aud, exp), and if everything is correct,
 * responds with an access token.
 *
 * @param signedJwt The JWT we just created and signed
 * @param options Auth options (consumerKey, username, loginUrl)
 * @returns Parsed and validated credentials with accessToken, instanceUrl, etc.
 */
async function exchangeJwtForToken(
  signedJwt: string,
  options: {
    consumerKey: string;
    username: string;
    loginUrl?: string | undefined;
    timeoutMs?: number;
    retries?: number;
    onRetry?: (attempt: number) => void;
  }
): Promise<AuthCredentials> {
  const tokenUrl = options.loginUrl
    ? `${options.loginUrl}/services/oauth2/token`
    : 'https://login.salesforce.com/services/oauth2/token';

  const formData = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', // Fixed grant type for JWT flow
    assertion: signedJwt, // Our signed JWT
    client_id: options.consumerKey, // Connected App key
  });

  // Use built-in fetch (Node 18+) to POST
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(tokenUrl, {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      });
      break;
    } catch (error) {
      if (attempt >= (options.retries ?? 0))
        throw new Error(
          `Salesforce token request failed after ${options.timeoutMs ?? 30_000} ms: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
          { cause: error }
        );
      await new Promise((resolve) => setTimeout(resolve, Math.min(250 * 2 ** attempt, 2000)));
      options.onRetry?.(attempt + 1);
    }
  }

  if (!response.ok) {
    // Salesforce returns specific error codes; surface them clearly
    const errorText = await response.text();
    throw new Error(
      `Salesforce authentication failed: ${response.status} ${response.statusText}. ` +
        `Response: ${redactSecrets(errorText)}`
    );
  }

  // Parse the JSON response
  const tokenData = (await response.json()) as Record<string, unknown>;

  // Validate + normalize the response shape before returning to the caller.
  // safeParse gives clear errors instead of silently passing `undefined` fields.
  const parsed = AuthCredentialsSchema.safeParse({
    accessToken: tokenData.access_token,
    instanceUrl: tokenData.instance_url,
    tokenType: tokenData.token_type,
    expiresIn: tokenData.expires_in,
  });

  if (!parsed.success) {
    throw new Error(
      `Unexpected token response from Salesforce: ${redactSecrets(parsed.error.message)}`
    );
  }

  return parsed.data;
}

// ---------------------------------------------------------------------------
// Public API: What validateCommand Calls
// ---------------------------------------------------------------------------

/**
 * Main entry point: gets authenticated for one validation run.
 *
 * This is the function validateCommand awaits.
 *
 * Intuition: The validate function says "I need credentials" and this
 * module figures out how to get them. The validate function doesn't
 * need to know about keys, endpoints, or HTTP — it just gets back
 * an access token and instance URL.
 *
 * @param options Auth configuration (consumer key, username, private key, etc.)
 * @returns Credentials valid for one validation run
 * @throws {Error} If authentication fails at any step — validateCommand catches this
 *                 and exits with code 2
 */
export async function getAuthCredentials(
  options: AuthOptions,
  timeoutMs = 30_000,
  retries = 0,
  onRetry?: (attempt: number) => void
): Promise<AuthCredentials> {
  // Step 1: Build the signed JWT
  const signedJwt = await buildJwtPayload(options);

  // Step 2: Exchange JWT for access token
  const credentials = await exchangeJwtForToken(signedJwt, {
    consumerKey: options.consumerKey,
    username: options.username,
    loginUrl: options.loginUrl,
    timeoutMs,
    retries,
    ...(onRetry ? { onRetry } : {}),
  });

  // Step 3: Return credentials to caller
  return credentials;
}

// ---------------------------------------------------------------------------
// Optional: Helper to Load Options from Environment
// ---------------------------------------------------------------------------

/**
 * Loads auth configuration from environment variables.
 *
 * This is the typical CI integration pattern. The pipeline sets these
 * as secrets/env vars, and the script reads them at runtime.
 *
 * Never hard-code credentials in the codebase — always use env vars
 * or a .env file (which should be git-ignored).
 *
 * @returns Parsed AuthOptions ready to pass to getAuthCredentials
 * @throws {Error} If required env vars are missing — clear error message
 */
/**
 * CI secret stores often flatten a PEM onto one line with literal `\n`
 * sequences (and sometimes wrap it in quotes). Restore real line breaks.
 */
export function normalisePrivateKey(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let key = value.trim();
  if (key.length >= 2 && /^(["']).*\1$/s.test(key)) key = key.slice(1, -1);
  return key.includes('-----BEGIN')
    ? key.replace(/(?:\\r)?\\n/g, '\n').replace(/\r\n/g, '\n')
    : key;
}

export function loadAuthOptionsFromEnv(loginUrl = 'https://test.salesforce.com'): AuthOptions {
  // Required: these MUST be set
  const consumerKey = process.env.SF_CONSUMER_KEY;
  const username = process.env.SF_USERNAME;
  const privateKey = normalisePrivateKey(process.env.SF_PRIVATE_KEY);

  if (!consumerKey) throw new Error('Missing required env var: SF_CONSUMER_KEY');
  if (!username) throw new Error('Missing required env var: SF_USERNAME');
  if (!privateKey) throw new Error('Missing required env var: SF_PRIVATE_KEY');

  // Optional: with defaults (sandbox is the safe default)
  return {
    consumerKey,
    username,
    privateKey,
    loginUrl,
  };
}
