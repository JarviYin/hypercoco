import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { http, type TransactionReceipt, createPublicClient, erc20Abi, parseEventLogs } from 'viem';
import { arbitrum } from 'viem/chains';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { redis } from '../lib/redis.js';

// Circle native USDC on Arbitrum One. No bridged variants or alternate assets.
const USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
export class PayoutError extends Error {}

const manifest = z.object({
  batchId: z.string().uuid(),
  referrer: z.string(),
  payer: z.string(),
  token: z.literal(USDC),
  chainId: z.literal(42161),
  afterBlock: z.string().regex(/^\d+$/),
  amountUsd: z.string().regex(/^\d+\.\d{6}$/),
  ids: z.array(z.string()).nonempty(),
});
type Batch = z.infer<typeof manifest>;
type Due = { id: string; rebateUsd: Prisma.Decimal };

function key(address: string) {
  return `rebate:pending:${address}`;
}
function amount(rows: Due[]) {
  const total = rows.reduce((n, row) => n.plus(row.rebateUsd), new Prisma.Decimal(0));
  if (total.lte(0)) throw new PayoutError('NothingDue');
  // Pay the sub-micro-USDC remainder in the recipient's favour, once per batch.
  return total.toFixed(6, Prisma.Decimal.ROUND_CEIL);
}

async function batchStillDue(batch: Batch) {
  const rows = await prisma.rebate.findMany({
    where: {
      referrerAddress: batch.referrer,
      id: { in: batch.ids },
      paidAt: null,
      paidTxHash: null,
    },
    select: { id: true, rebateUsd: true },
  });
  return rows.length === batch.ids.length && amount(rows) === batch.amountUsd;
}

async function clearManifestIfCurrent(referrer: string, raw: string) {
  try {
    const result = await redis.eval(
      "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end return 0",
      1,
      key(referrer),
      raw,
    );
    return result === 1;
  } catch {
    return false;
  }
}

async function payoutReader() {
  const payer = env.REBATE_PAYER_ADDRESS?.toLowerCase();
  if (!env.HL_MAINNET || !payer || !env.REBATE_RPC_URL || /^0x0+$/.test(payer)) {
    throw new PayoutError('PayoutNotConfigured');
  }
  const client = createPublicClient({ chain: arbitrum, transport: http(env.REBATE_RPC_URL) });
  if ((await client.getChainId()) !== 42161) throw new PayoutError('WrongChain');
  return { payer, client };
}

export async function freezePayout(referrer: string) {
  const { payer, client } = await payoutReader();
  if (payer === referrer) throw new PayoutError('InvalidRecipient');
  const existing = await redis.get(key(referrer));
  if (existing) {
    const batch = manifest.parse(JSON.parse(existing));
    if (batch.referrer !== referrer || batch.payer !== payer)
      throw new PayoutError('BatchMismatch');
    // A Redis cleanup failure after a completed payment must not resurrect an
    // already-paid manifest. Likewise, another administrator may settle some
    // rows while this reservation is cached. Reuse only an exact still-due set.
    if (await batchStillDue(batch)) return batch;
    const cleared = await clearManifestIfCurrent(referrer, existing);
    if (!cleared) {
      const latest = await redis.get(key(referrer));
      if (latest && latest !== existing) return freezePayout(referrer);
      throw new PayoutError('StaleBatchCleanupFailed');
    }
    return freezePayout(referrer);
  }
  const rows = await prisma.rebate.findMany({
    where: { referrerAddress: referrer, paidAt: null, paidTxHash: null },
    orderBy: { id: 'asc' },
    select: { id: true, rebateUsd: true },
    take: 1000,
  });
  const amountUsd = amount(rows);
  const batch = manifest.parse({
    batchId: randomUUID(),
    referrer,
    payer,
    token: USDC,
    chainId: 42161,
    afterBlock: (await client.getBlockNumber({ cacheTime: 0 })).toString(),
    ids: rows.map((r) => r.id),
    amountUsd,
  });
  const reserved = await redis.set(key(referrer), JSON.stringify(batch), 'NX');
  if (!reserved) throw new PayoutError('BatchAlreadyReserved');
  return batch;
}

export function verifyPayoutReceipt(batch: Batch, receipt: TransactionReceipt, finalized: bigint) {
  if (
    receipt.status !== 'success' ||
    receipt.blockNumber <= BigInt(batch.afterBlock) ||
    receipt.blockNumber > finalized
  )
    throw new PayoutError('ReceiptNotFinal');
  const transfers = parseEventLogs({
    abi: erc20Abi,
    eventName: 'Transfer',
    logs: receipt.logs,
  }).filter(
    (event) =>
      event.address.toLowerCase() === USDC &&
      event.args.from.toLowerCase() === batch.payer &&
      event.args.to.toLowerCase() === batch.referrer,
  );
  if (
    transfers.length !== 1 ||
    transfers[0]?.args.value !== BigInt(batch.amountUsd.replace('.', ''))
  ) {
    throw new PayoutError('PaymentMismatch');
  }
}

export async function settleBatch(batch: Batch, txHash: string) {
  return prisma.$transaction(
    async (tx) => {
      const used = await tx.rebate.findFirst({
        where: { paidTxHash: { equals: txHash, mode: 'insensitive' } },
        select: { id: true },
      });
      const where = {
        referrerAddress: batch.referrer,
        id: { in: batch.ids },
        paidAt: null,
        paidTxHash: null,
      };
      if (used) {
        // A retry after Redis cleanup failed is safe only when this exact manifest
        // was fully settled by the same receipt. A receipt used for any other row
        // remains a hard conflict and cannot be claimed by this batch.
        const settled = await tx.rebate.findMany({
          where: { referrerAddress: batch.referrer, id: { in: batch.ids } },
          select: { id: true, rebateUsd: true, paidAt: true, paidTxHash: true },
        });
        const isSameBatch =
          settled.length === batch.ids.length &&
          amount(settled) === batch.amountUsd &&
          settled.every(
            (row) =>
              row.paidAt != null &&
              row.paidTxHash != null &&
              row.paidTxHash.toLowerCase() === txHash.toLowerCase(),
          );
        if (isSameBatch) {
          return {
            ok: true,
            rowsPaid: settled.length,
            amountUsd: batch.amountUsd,
            batchId: batch.batchId,
            txHash,
          };
        }
        throw new PayoutError('ReceiptAlreadyUsed');
      }
      const rows = await tx.rebate.findMany({ where, select: { id: true, rebateUsd: true } });
      if (rows.length !== batch.ids.length || amount(rows) !== batch.amountUsd)
        throw new PayoutError('BatchChanged');
      const updated = await tx.rebate.updateMany({
        where,
        data: { paidAt: new Date(), paidTxHash: txHash },
      });
      if (updated.count !== rows.length) throw new PayoutError('BatchChanged');
      return {
        ok: true,
        rowsPaid: updated.count,
        amountUsd: batch.amountUsd,
        batchId: batch.batchId,
        txHash,
      };
    },
    { isolationLevel: 'Serializable' },
  );
}

export async function recordPayout(referrer: string, batchId: string, txHash: `0x${string}`) {
  const raw = await redis.get(key(referrer));
  if (!raw) throw new PayoutError('NoPendingBatch');
  const batch = manifest.parse(JSON.parse(raw));
  const { client, payer } = await payoutReader();
  if (batch.batchId !== batchId || batch.referrer !== referrer || batch.payer !== payer) {
    throw new PayoutError('BatchMismatch');
  }
  const receipt = await client.getTransactionReceipt({ hash: txHash });
  const [finalized, canonical] = await Promise.all([
    client.getBlock({ blockTag: 'finalized' }),
    client.getBlock({ blockNumber: receipt.blockNumber }),
  ]);
  if (receipt.transactionHash.toLowerCase() !== txHash || receipt.blockHash !== canonical.hash) {
    throw new PayoutError('ReceiptMismatch');
  }
  verifyPayoutReceipt(batch, receipt, finalized.number);
  const result = await settleBatch(batch, txHash);
  // Never remove another administrator's newer reservation.
  await clearManifestIfCurrent(referrer, raw);
  return result;
}
