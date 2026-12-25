import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { effectiveCopyEngineMode } from '../live-agent/release-gates.js';
import { runCopyEngineForLead } from './copy-engine.js';
import { SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS } from './live-authorization.js';

export interface WsMirrorStatus {
  connected: boolean;
  subscribedLeads: number;
  latencyMode: 'realtime_ws' | 'polling';
  lastEventAt: string | null;
}

const DEBOUNCE_MS = 800;
const REFRESH_MS = 60_000;
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const BASE_BACKOFF_MS = 1_500;
const MAX_BACKOFF_MS = 30_000;

let ws: WebSocket | null = null;
let stopped = true;
let connected = false;
let lastEventAt: string | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
let pingTimer: NodeJS.Timeout | null = null;
let pongTimer: NodeJS.Timeout | null = null;
let awaitingPong = false;
let backoffMs = BASE_BACKOFF_MS;
const subscribed = new Set<string>();
const debounceTimers = new Map<string, NodeJS.Timeout>();

function clearHeartbeatTimers(): void {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (pongTimer) {
    clearTimeout(pongTimer);
    pongTimer = null;
  }
  awaitingPong = false;
}

function sendSub(method: 'subscribe' | 'unsubscribe', user: string): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ method, subscription: { type: 'userFills', user } }));
  } catch (err) {
    logger.warn({ user, method, err: (err as Error).message }, 'ws-mirror: send failed');
  }
}

async function syncSubscriptions(): Promise<void> {
  if (stopped) return;
  try {
    const rows = await prisma.follow.findMany({
      where: {
        liveAuthorizedAt: { not: null },
        liveAuthorizationVersion: { in: [...SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS] },
        enabled: true,
        state: { in: ['active', 'paused'] },
      },
      select: { smartMoney: { select: { address: true } } },
    });
    const desired = new Set(rows.map((r) => r.smartMoney.address.toLowerCase()));
    for (const addr of desired) {
      if (!subscribed.has(addr)) {
        subscribed.add(addr);
        sendSub('subscribe', addr);
      }
    }
    for (const addr of [...subscribed]) {
      if (!desired.has(addr)) {
        subscribed.delete(addr);
        sendSub('unsubscribe', addr);
      }
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'ws-mirror: subscription refresh failed');
  }
}

function scheduleLeadRun(leadAddr: string): void {
  const existing = debounceTimers.get(leadAddr);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    debounceTimers.delete(leadAddr);
    void runCopyEngineForLead(leadAddr);
  }, DEBOUNCE_MS);
  debounceTimers.set(leadAddr, timer);
}

function handleMessage(raw: string): void {
  let msg: {
    channel?: string;
    data?: { isSnapshot?: boolean; user?: string; fills?: unknown[] };
  };
  try {
    msg = JSON.parse(raw) as typeof msg;
  } catch {
    return;
  }
  if (msg.channel === 'pong') return;
  if (msg.channel !== 'userFills' || !msg.data) return;
  if (msg.data.isSnapshot) return;
  const user = typeof msg.data.user === 'string' ? msg.data.user.toLowerCase() : null;
  if (!user || !subscribed.has(user)) return;
  if (!Array.isArray(msg.data.fills) || msg.data.fills.length === 0) return;
  lastEventAt = new Date().toISOString();
  scheduleLeadRun(user);
}

function terminateDeadSocket(socket: WebSocket, reason: string): void {
  if (ws !== socket) return;
  logger.warn({ reason }, 'ws-mirror: terminating stale WebSocket and reconnecting');
  connected = false;
  clearHeartbeatTimers();
  ws = null;
  try {
    socket.close();
  } catch {
    // ignore close errors on half-open socket
  }
  if (!stopped) scheduleReconnect();
}

function connect(): void {
  if (stopped) return;
  let socket: WebSocket;
  try {
    socket = new WebSocket(env.HL_WS_URL);
    ws = socket;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'ws-mirror: WebSocket init failed');
    scheduleReconnect();
    return;
  }

  socket.addEventListener('open', () => {
    if (ws !== socket) return;
    connected = true;
    backoffMs = BASE_BACKOFF_MS;
    logger.info({ url: env.HL_WS_URL }, 'ws-mirror: connected to Hyperliquid WS');
    for (const addr of subscribed) sendSub('subscribe', addr);
    void syncSubscriptions();
    clearHeartbeatTimers();
    pingTimer = setInterval(() => {
      if (ws !== socket || socket.readyState !== WebSocket.OPEN) {
        terminateDeadSocket(socket, 'socket not open during ping');
        return;
      }
      if (awaitingPong) {
        terminateDeadSocket(socket, 'missed previous pong');
        return;
      }
      try {
        awaitingPong = true;
        socket.send(JSON.stringify({ method: 'ping' }));
        if (pongTimer) clearTimeout(pongTimer);
        pongTimer = setTimeout(() => {
          pongTimer = null;
          if (awaitingPong && ws === socket) {
            terminateDeadSocket(socket, 'pong timeout');
          }
        }, PONG_TIMEOUT_MS);
      } catch {
        terminateDeadSocket(socket, 'ping send failed');
      }
    }, PING_INTERVAL_MS);
  });

  socket.addEventListener('message', (event) => {
    if (ws !== socket) return;
    // Any incoming frame (including `{"channel":"pong"}`) proves socket liveness.
    awaitingPong = false;
    if (pongTimer) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
    const text = typeof event.data === 'string' ? event.data : String(event.data);
    handleMessage(text);
  });

  socket.addEventListener('close', () => {
    if (ws !== socket) return;
    connected = false;
    ws = null;
    clearHeartbeatTimers();
    if (!stopped) scheduleReconnect();
  });

  socket.addEventListener('error', () => {
    if (ws !== socket) return;
    connected = false;
  });
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer) return;
  const delay = backoffMs;
  backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

export function startWsMirror(): void {
  if (effectiveCopyEngineMode(env.COPY_ENGINE_MODE) !== 'live' || !env.ENABLE_SCHEDULER) {
    logger.info('ws-mirror: disabled (requires COPY_ENGINE_MODE=live and ENABLE_SCHEDULER=true)');
    return;
  }
  if (!stopped) return;
  stopped = false;
  connect();
  refreshTimer = setInterval(() => {
    void syncSubscriptions();
  }, REFRESH_MS);
}

export function stopWsMirror(): void {
  stopped = true;
  connected = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  clearHeartbeatTimers();
  for (const timer of debounceTimers.values()) clearTimeout(timer);
  debounceTimers.clear();
  subscribed.clear();
  if (ws) {
    const socket = ws;
    ws = null;
    try {
      socket.close();
    } catch {
      // ignore
    }
  }
}

export function getWsMirrorStatus(): WsMirrorStatus {
  return {
    connected,
    subscribedLeads: subscribed.size,
    latencyMode: connected ? 'realtime_ws' : 'polling',
    lastEventAt,
  };
}
