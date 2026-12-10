/* Interactive OAuth login. Run: npm run login */
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

import { createPkce, buildAuthorizeUrl, splitPastedCode, exchangeCode, SCOPES, CLIENT_ID } from '../src/oauth.js';
import { writeStore, readStore, STORE_PATH } from '../src/store.js';

const { verifier, challenge, state } = createPkce();
const url = buildAuthorizeUrl({ challenge, state });

console.log('\nAuthorize this server with your Claude account.\n');
console.log(`  client_id : ${CLIENT_ID}`);
console.log(`  scopes    : ${SCOPES}`);
console.log(`  store     : ${STORE_PATH}\n`);
console.log('1. Open this URL in your browser:\n');
console.log(`   ${url}\n`);
console.log('2. Approve the request. The page will show an authorization code.');
console.log('3. Paste it below (the "code#state" form is fine).\n');

const rl = createInterface({ input: stdin, output: stdout });
const pasted = await rl.question('Authorization code: ');
rl.close();

if (!pasted.trim()) {
  console.error('\nNo code entered. Aborted.');
  process.exit(1);
}

const { code, state: pastedState } = splitPastedCode(pasted);

if (pastedState && pastedState !== state) {
  console.error('\nState mismatch — the pasted code does not belong to this login attempt.');
  console.error('Start over with `npm run login`.');
  process.exit(1);
}

try {
  const credential = await exchangeCode({ code, verifier, state: pastedState ?? state });
  writeStore(credential);

  const granted = credential.scopes ?? [];
  console.log(`\nSaved to ${STORE_PATH}`);
  console.log(`Scopes granted: ${granted.length ? granted.join(' ') : '(not reported)'}`);
  if (credential.expiresAt) {
    console.log(`Access token expires: ${new Date(credential.expiresAt).toLocaleString()}`);
  }
  console.log(`Refresh token: ${credential.refreshToken ? 'stored' : 'NOT returned — you will need to log in again when this expires'}`);

  if (granted.length && !granted.includes('user:profile')) {
    console.warn('\nWarning: user:profile was NOT granted. The usage endpoint will reject this token.');
    process.exit(2);
  }
  console.log('\nDone. Verify with: node scripts/smoke-test.mjs');
} catch (err) {
  console.error(`\nLogin failed: ${err.message}`);
  process.exit(1);
}
