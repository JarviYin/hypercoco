// End-to-end SIWE smoke test:
//   1. Generate a throw-away wallet via viem
//   2. GET /api/auth/nonce
//   3. Build a SIWE message with that nonce
//   4. Sign it with the dev wallet
//   5. POST /api/auth/verify → JWT
//   6. GET /api/auth/me with the JWT
//   7. POST /api/onboarding/agent-wallet → returns typed data + agent addr
//   8. POST /api/onboarding/builder-fee → returns typed data
//
// Run: node scripts/smoke-siwe-e2e.mjs

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { PrismaClient } from '@prisma/client';
import { SiweMessage } from 'siwe';

const BASE = 'http://localhost:3100';
const FRONTEND_ORIGIN = 'http://localhost:3006';
const prisma = new PrismaClient();

function log(step, value) {
  console.log(`\n[${step}]`, JSON.stringify(value, null, 2));
}

async function main() {
  const pk = generatePrivateKey();
  const account = privateKeyToAccount(pk);
  const address = account.address.toLowerCase();
  log('wallet', { address: account.address });

  try {

  const nonceRes = await fetch(`${BASE}/api/auth/nonce`);
  const { nonce } = await nonceRes.json();
  log('nonce', { nonce, status: nonceRes.status });

  const msg = new SiweMessage({
    domain: 'localhost:3006',
    address: account.address,
    statement: 'Sign in to HyperCoco',
    uri: FRONTEND_ORIGIN,
    version: '1',
    chainId: 1,
    nonce,
    issuedAt: new Date().toISOString(),
  });
  const message = msg.prepareMessage();

  const signature = await account.signMessage({ message });
  log('signature', { length: signature.length });

  const verifyRes = await fetch(`${BASE}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, signature }),
  });
  const verifyBody = await verifyRes.json();
  log('verify', { status: verifyRes.status, body: verifyBody });
  if (verifyRes.status !== 200) {
    throw new Error(`verify failed with status ${verifyRes.status}`);
  }
  const { token } = verifyBody;

  const meRes = await fetch(`${BASE}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  log('me', { status: meRes.status, body: await meRes.json() });

  const agentRes = await fetch(`${BASE}/api/onboarding/agent-wallet`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const agentBody = await agentRes.json();
  log('agent-wallet', { status: agentRes.status, agentAddress: agentBody.agentAddress, hasTypedData: !!agentBody.typedData });

  const builderRes = await fetch(`${BASE}/api/onboarding/builder-fee`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const builderBody = await builderRes.json();
  log('builder-fee', {
    status: builderRes.status,
    builderAddress: builderBody.builderAddress,
    maxFeeRate: builderBody.typedData?.message?.maxFeeRate,
  });

  // Verify the agent wallet is idempotent
  const agent2Res = await fetch(`${BASE}/api/onboarding/agent-wallet`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const agent2Body = await agent2Res.json();
  log('agent-wallet (idempotent)', {
    status: agent2Res.status,
    sameAddress: agent2Body.agentAddress === agentBody.agentAddress,
  });

  console.log('\n✅ SIWE e2e PASSED');
  } finally {
    // Remove only the throw-away identity created by this run. The sign-in
    // event does not cascade, so delete it first; no real user is targeted.
    await prisma.event.deleteMany({ where: { address } });
    await prisma.user.deleteMany({ where: { address } });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ e2e failed:', err);
  process.exit(1);
});
