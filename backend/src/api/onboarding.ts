import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyInstance } from 'fastify';
import { verifyTypedData } from 'viem';
import { z } from 'zod';
import { requireExpectedAccount } from '../auth/expected-account.js';
import { requireAuth } from '../auth/middleware.js';
import { walletActionsEnabled } from '../hyperliquid/fees.js';
import { maxBuilderFeeForHyperCoco } from '../hyperliquid/info.js';
import { env } from '../lib/env.js';
import { humanizeOnboardingHlError } from '../live-agent/hl-errors.js';
import { getLiveReadiness } from '../live-agent/readiness.js';
import { HL_CHAIN, HL_SIGNATURE_CHAIN_ID } from '../onboarding/eip712.js';
import {
  HlBroadcastError,
  agentNameWithMaxValidity,
  broadcastUserSignedAction,
  buildApproveAgentTypedData,
  buildApproveBuilderFeeTypedData,
  ensureAgentWallet,
  getStoredAgentAddress,
  markAgentApproved,
  markBuilderApproved,
  signatureFromHex,
} from '../onboarding/index.js';

/** The signed message + main-wallet ECDSA signature returned by the frontend. */
const signedFields = z.object({
  hyperliquidChain: z.literal(HL_CHAIN),
  signatureChainId: z.literal(`0x${HL_SIGNATURE_CHAIN_ID.toString(16)}`),
  nonce: z.number().int().positive().safe(),
});
const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/);
const signature = z.string().regex(/^0x[a-fA-F0-9]{130}$/);
const confirmBodySchema = z.object({
  action: signedFields
    .extend({ agentAddress: address, agentName: z.string().min(1).max(128) })
    .strict(),
  signature,
});
const confirmBuilderBodySchema = z.object({
  action: signedFields.extend({ builder: address, maxFeeRate: z.string() }).strict(),
  signature,
  maxFeeBps: z.number().int().min(1).max(10),
});

async function requireWalletActions(_req: FastifyRequest, reply: FastifyReply) {
  if (!walletActionsEnabled()) {
    return reply
      .code(403)
      .send({ error: 'WalletActionsDisabled', code: 'WALLET_ACTIONS_DISABLED' });
  }
}

async function signedBySession(
  user: string,
  signature: string,
  typed:
    | ReturnType<typeof buildApproveAgentTypedData>
    | ReturnType<typeof buildApproveBuilderFeeTypedData>,
) {
  return verifyTypedData({
    ...typed,
    address: user as `0x${string}`,
    signature: signature as `0x${string}`,
  }).catch(() => false);
}

const walletGuards = [requireAuth, requireExpectedAccount, requireWalletActions];

export async function onboardingRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/onboarding/readiness
   * Read-only source of truth for the funding → permissions → explicit-live
   * journey. No signature prompt should be shown before this says the relevant
   * step is current.
   */
  app.get('/api/onboarding/readiness', { preHandler: [requireAuth] }, async (req, reply) => {
    try {
      return await getLiveReadiness(req.user.sub);
    } catch (err) {
      req.log.warn({ err }, 'onboarding/readiness failed closed');
      return reply.code(502).send({
        error: 'ReadinessUnavailable',
        message: '暂时无法确认 Hyperliquid 账户状态，请稍后重试。',
      });
    }
  });

  /**
   * POST /api/onboarding/agent-wallet
   * Step 1: ensure the user has an Agent Wallet, return its address +
   * EIP-712 typed data the user must sign with their main wallet.
   */
  app.post('/api/onboarding/agent-wallet', { preHandler: walletGuards }, async (req, reply) => {
    try {
      const readiness = await getLiveReadiness(req.user.sub);
      if (!readiness.funded) {
        return reply.code(412).send({
          error: 'AccountNotFunded',
          code: 'ACCOUNT_NOT_FUNDED',
          message: '请先完成 Hyperliquid 入金并等待到账，再启用 Agent 交易权限。',
          nextAction: 'fund',
          readiness,
        });
      }
      const userAddress = req.user.sub;
      const { agentAddress } = await ensureAgentWallet(userAddress);
      const typedData = buildApproveAgentTypedData({
        agentAddress: agentAddress as `0x${string}`,
        agentName: agentNameWithMaxValidity(),
      });
      return { agentAddress, typedData, readiness };
    } catch (err) {
      req.log.warn({ err }, 'agent-wallet preflight failed closed');
      return reply.code(502).send({
        error: 'ReadinessUnavailable',
        message: '暂时无法确认账户入金状态，因此没有发起签名。请稍后重试。',
      });
    }
  });

  /**
   * POST /api/onboarding/agent-wallet/confirm
   * Step 2: receive the user's signed message, BROADCAST to HL exchange
   * endpoint so the protocol actually whitelists our agent, then mark
   * the User row.
   */
  app.post(
    '/api/onboarding/agent-wallet/confirm',
    { preHandler: walletGuards },
    async (req, reply) => {
      const parsed = confirmBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      // SECURITY/INTEGRITY: the client sends an arbitrary `action` object. Bind it to
      // OUR stored agent before broadcasting + marking approved — otherwise a stale
      // cached typedData or a client bug (esp. after the ensureAgentWallet race) would
      // approve a DIFFERENT agent on HL while we mark our own (mismatched) agent as
      // approved, permanently stranding the user's trading with no auto-recovery.
      const storedAgent = await getStoredAgentAddress(req.user.sub);
      const signedAgent = String(parsed.data.action.agentAddress ?? '').toLowerCase();
      if (!storedAgent || signedAgent !== storedAgent.toLowerCase()) {
        return reply.code(409).send({
          error: 'AgentMismatch',
          message:
            'This signature approves a different agent than your current Agent Wallet. Please restart “Enable trading” to sign a fresh approval.',
        });
      }
      const typed = buildApproveAgentTypedData({
        agentAddress: parsed.data.action.agentAddress as `0x${string}`,
        agentName: parsed.data.action.agentName,
        nonce: parsed.data.action.nonce,
      });
      if (!(await signedBySession(req.user.sub, parsed.data.signature, typed))) {
        return reply.code(409).send({ error: 'SignerMismatch' });
      }
      try {
        const sig = signatureFromHex(parsed.data.signature);
        // HL's /exchange expects the action object to carry a "type"
        // discriminator ("approveAgent") so it knows which action variant
        // to deserialize into. The EIP-712 typed-data hash only covers the
        // fields declared in `types`, so adding `type` here does NOT break
        // signature verification on HL's side.
        const action = { type: 'approveAgent', ...parsed.data.action };
        await broadcastUserSignedAction(action, sig);
        await markAgentApproved(req.user.sub);
        return { ok: true };
      } catch (err) {
        if (err instanceof HlBroadcastError) {
          req.log.warn({ err: err.message }, 'agent-wallet/confirm: HL rejected');
          // Map HL's cryptic errors to actionable guidance. The most common one
          // for power users: HL caps the number of API wallets per account by
          // cumulative volume (limit rises as you trade). At the cap, approving
          // HyperCoco's agent fails until an unused API wallet is removed.
          const humanized = humanizeOnboardingHlError(err.message);
          const status = humanized.code === 'ACCOUNT_NOT_FUNDED' ? 412 : 502;
          return reply.code(status).send({
            error: humanized.code === 'ACCOUNT_NOT_FUNDED' ? 'AccountNotFunded' : 'HlRejected',
            ...humanized,
          });
        }
        req.log.error({ err }, 'agent-wallet/confirm: failed');
        return reply.code(500).send({ error: 'InternalError', message: (err as Error).message });
      }
    },
  );

  /**
   * POST /api/onboarding/builder-fee
   * Same shape: return typed data for the user to sign.
   */
  app.post('/api/onboarding/builder-fee', { preHandler: walletGuards }, async (req, reply) => {
    if (!env.HYPERCOCO_BUILDER_ADDRESS || !env.HYPERCOCO_BUILDER_FEE_BPS) {
      return reply.code(503).send({
        error: 'BuilderNotConfigured',
        hint: 'HYPERCOCO_BUILDER_ADDRESS env not set',
      });
    }
    try {
      const readiness = await getLiveReadiness(req.user.sub);
      if (!readiness.funded) {
        return reply.code(412).send({
          error: 'AccountNotFunded',
          code: 'ACCOUNT_NOT_FUNDED',
          message: '请先完成 Hyperliquid 入金并等待到账，再启用交易权限。',
          nextAction: 'fund',
          readiness,
        });
      }
      if (!readiness.permissions.agentApproved) {
        return reply.code(412).send({
          error: 'AgentNotApproved',
          code: 'AGENT_NOT_APPROVED',
          message: '请先完成 Agent Wallet 授权，再进行 Builder 手续费授权。',
          nextAction: 'agent',
          readiness,
        });
      }
      const feeBps = env.HYPERCOCO_BUILDER_FEE_BPS;
      const maxFeeRate = `${(feeBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
      const typedData = buildApproveBuilderFeeTypedData({
        builderAddress: env.HYPERCOCO_BUILDER_ADDRESS as `0x${string}`,
        maxFeeRate,
      });
      return {
        builderAddress: env.HYPERCOCO_BUILDER_ADDRESS,
        feeBps,
        maxFeeRate,
        typedData,
        readiness,
      };
    } catch (err) {
      req.log.warn({ err }, 'builder-fee preflight failed closed');
      return reply.code(502).send({
        error: 'ReadinessUnavailable',
        message: '暂时无法确认账户授权条件，因此没有发起签名。请稍后重试。',
      });
    }
  });

  /**
   * POST /api/onboarding/builder-fee/confirm
   * Receive signed action, broadcast to HL, mark builderApproved.
   */
  app.post(
    '/api/onboarding/builder-fee/confirm',
    { preHandler: walletGuards },
    async (req, reply) => {
      const parsed = confirmBuilderBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      // INTEGRITY: bind the client action to OUR builder address before broadcasting +
      // marking approved, so a tampered/stale action can't register a different builder
      // while we mark this user builder-approved.
      const signedBuilder = String(parsed.data.action.builder ?? '').toLowerCase();
      if (
        !env.HYPERCOCO_BUILDER_ADDRESS ||
        parsed.data.maxFeeBps !== env.HYPERCOCO_BUILDER_FEE_BPS ||
        parsed.data.action.maxFeeRate !== `${env.HYPERCOCO_BUILDER_FEE_BPS / 100}%` ||
        signedBuilder !== env.HYPERCOCO_BUILDER_ADDRESS.toLowerCase()
      ) {
        return reply.code(409).send({
          error: 'BuilderMismatch',
          message:
            'This signature approves a different builder than HyperCoco. Please restart to sign a fresh approval.',
        });
      }
      const typed = buildApproveBuilderFeeTypedData({
        builderAddress: parsed.data.action.builder as `0x${string}`,
        maxFeeRate: parsed.data.action.maxFeeRate,
        nonce: parsed.data.action.nonce,
      });
      if (!(await signedBySession(req.user.sub, parsed.data.signature, typed))) {
        return reply.code(409).send({ error: 'SignerMismatch' });
      }
      try {
        const sig = signatureFromHex(parsed.data.signature);
        const action = { type: 'approveBuilderFee', ...parsed.data.action };
        await broadcastUserSignedAction(action, sig);
        await markBuilderApproved(req.user.sub, parsed.data.maxFeeBps);
        return { ok: true };
      } catch (err) {
        if (err instanceof HlBroadcastError) {
          // RECONCILE against on-chain truth: a lost response after HL already processed
          // the action makes the same-nonce retry return a rejection for an approval that
          // is in fact LIVE. If the builder cap on-chain is at least the fee we charge,
          // the broadcast really succeeded — mark it and return success instead of a false
          // "HL rejected". Check SUFFICIENCY (>= required), not mere presence: a stale
          // smaller approval (out-of-band, or an older/lower rate) must NOT reconcile a
          // genuinely-failed 0.1% approval to success. maxBuilderFee is in tenths-of-bps
          // (100 = 10 bps = 0.1%); the fee we charge is HYPERCOCO_BUILDER_FEE_BPS bps.
          const requiredTenthsBps = env.HYPERCOCO_BUILDER_FEE_BPS * 10;
          const onchainMaxFee = await maxBuilderFeeForHyperCoco(req.user.sub).catch(() => 0);
          if (requiredTenthsBps > 0 && onchainMaxFee >= requiredTenthsBps) {
            await markBuilderApproved(req.user.sub, parsed.data.maxFeeBps);
            req.log.info(
              { onchainMaxFee },
              'builder-fee/confirm: HL response lost but approval live on-chain — reconciled to success',
            );
            return { ok: true };
          }
          req.log.warn({ err: err.message }, 'builder-fee/confirm: HL rejected');
          const humanized = humanizeOnboardingHlError(err.message);
          const status = humanized.code === 'ACCOUNT_NOT_FUNDED' ? 412 : 502;
          return reply.code(status).send({
            error: humanized.code === 'ACCOUNT_NOT_FUNDED' ? 'AccountNotFunded' : 'HlRejected',
            ...humanized,
          });
        }
        req.log.error({ err }, 'builder-fee/confirm: failed');
        return reply.code(500).send({ error: 'InternalError', message: (err as Error).message });
      }
    },
  );
}
