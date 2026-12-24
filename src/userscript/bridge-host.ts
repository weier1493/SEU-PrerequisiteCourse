import {
  BRIDGE_PROTOCOL,
  type BridgeHeartbeat,
  type BridgeRequest,
  type BridgeResponse,
} from '@core/schema';
import type { PortalAdapter } from './adapters/types';

const GM_KEY_HEARTBEAT = 'xuanke_bridge_heartbeat_v1';
const GM_KEY_REQUEST = 'xuanke_bridge_request_v1';
const GM_KEY_RESPONSE = 'xuanke_bridge_response_v1';
const GM_KEY_ACTIVE_PORTAL = 'xuanke_active_portal_v1';
const OWNER_STALE_MS = 180_000;

export const SCRIPT_VERSION = '1.0.9';

function createTabOwnerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const EVENT_WEB_TO_TM = 'xuanke-bridge:web->tm';
const EVENT_TM_TO_WEB = 'xuanke-bridge:tm->web';

function safeGmSet<T>(key: string, val: T): void {
  try {
    GM_setValue(key, val);
  } catch (err) {
    console.warn('[xuanke-bridge] GM_setValue failed:', err);
  }
}

function safeGmGet<T>(key: string, fallback: T): T {
  try {
    return GM_getValue<T>(key, fallback);
  } catch {
    return fallback;
  }
}

/**
 * Runs on the university course-selection portal tab (e.g. newxk.urp.seu.edu.cn).
 * Publishes live heartbeats and handles read-only Stage-1 / Stage-2 RPC requests.
 *
 * Uses BOTH GM_addValueChangeListener (without relying on Chromium MV3's flaky `remote` flag
 * across file:// <-> https://) AND a lightweight GM_getValue poll fallback with requestId dedup.
 */
export function startPortalBridgeHost(
  adapter: PortalAdapter,
  onActivity?: (message: string) => void,
): { pushHeartbeat: () => void } {
  const startedAt = Date.now();
  const owner = createTabOwnerId();
  const isActive = (): boolean => safeGmGet<string>(GM_KEY_ACTIVE_PORTAL, '') === owner;
  const ensureActiveOrTakeover = (): boolean => {
    const current = safeGmGet<string>(GM_KEY_ACTIVE_PORTAL, '');
    if (current === owner) return true;
    if (!current) {
      safeGmSet(GM_KEY_ACTIVE_PORTAL, owner);
      return true;
    }
    const hb = safeGmGet<BridgeHeartbeat | null>(GM_KEY_HEARTBEAT, null);
    if (!hb || !hb.portalOnline || Date.now() - hb.updatedAt > OWNER_STALE_MS) {
      safeGmSet(GM_KEY_ACTIVE_PORTAL, owner);
      return true;
    }
    return false;
  };
  const processedRequestIds = new Set<string>();

  const pushHeartbeat = (): void => {
    if (!ensureActiveOrTakeover()) return;
    const st = adapter.getStatus();
    const hb: BridgeHeartbeat = {
      protocol: BRIDGE_PROTOCOL,
      version: SCRIPT_VERSION,
      schoolId: st.schoolId,
      portalUrl: location.origin + location.pathname,
      portalOnline: true,
      batchId: st.batchId,
      learnedTabs: st.learnedTabs,
      capturedCount: st.capturedCount,
      updatedAt: Date.now(),
    };
    safeGmSet(GM_KEY_HEARTBEAT, hb);
  };

  const handleRequest = async (req: BridgeRequest | null | undefined): Promise<void> => {
    if (!req || req.protocol !== BRIDGE_PROTOCOL || !req.requestId) return;
    // Ignore stale requests written before this tab opened (or older than 60s)
    if (req.timestamp < startedAt - 5000 || Date.now() - req.timestamp > 60_000) return;
    if (processedRequestIds.has(req.requestId)) return;
    if (!ensureActiveOrTakeover()) return;
    const lastRes = safeGmGet<BridgeResponse | null>(GM_KEY_RESPONSE, null);
    if (lastRes?.requestId === req.requestId) {
      processedRequestIds.add(req.requestId);
      return;
    }
    processedRequestIds.add(req.requestId);

    const reply = (
      partial: Omit<BridgeResponse, 'protocol' | 'requestId' | 'action' | 'timestamp'>,
    ) => {
      if (!isActive()) return;
      const res: BridgeResponse = {
        protocol: BRIDGE_PROTOCOL,
        requestId: req.requestId,
        action: req.action,
        timestamp: Date.now(),
        ...partial,
      };
      safeGmSet(GM_KEY_RESPONSE, res);
    };

    try {
      if (req.action === 'PING') {
        const st = adapter.getStatus();
        reply({
          ok: true,
          heartbeat: {
            protocol: BRIDGE_PROTOCOL,
            version: SCRIPT_VERSION,
            schoolId: st.schoolId,
            portalUrl: location.origin + location.pathname,
            portalOnline: true,
            batchId: st.batchId,
            learnedTabs: st.learnedTabs,
            capturedCount: st.capturedCount,
            updatedAt: Date.now(),
          },
        });
        return;
      }

      if (req.action === 'FETCH_STAGE1') {
        onActivity?.('收到排课器请求：正在拉取第 1 阶段（必选/限选）…');
        const snapshot = await adapter.fetchStage1();
        pushHeartbeat();
        onActivity?.(`第 1 阶段已回传 ${snapshot.sections.length} 条教学班。`);
        reply({ ok: true, snapshot });
        return;
      }

      if (req.action === 'FETCH_STAGE2') {
        if (!req.payload) {
          reply({
            ok: false,
            errorCode: 'ADAPTER_ERROR',
            errorMessage: '缺少 Stage2FilterQuery 筛选条件',
          });
          return;
        }
        onActivity?.(`收到排课器请求：正在拉取栏目 ${req.payload.targetTabs.join(', ')}…`);
        const stage2 = await adapter.fetchStage2(req.payload);
        pushHeartbeat();
        onActivity?.(
          `第 2 阶段已回传 ${stage2.sections.length} 条（扫描 ${stage2.stats.scannedRaw} 条）。`,
        );
        reply({ ok: true, stage2 });
        return;
      }

      if (req.action === 'EXPORT_PROBE') {
        const probe = adapter.exportAnonymizedProbe();
        onActivity?.(`已向排课器回传 ${probe.entries.length} 条脱敏接口样本。`);
        reply({ ok: true, probe });
        return;
      }
    } catch (err) {
      const errObj = err as { code?: string; message?: string };
      const errorCode =
        errObj?.code === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'ADAPTER_ERROR';
      const msg = errObj?.message || '采集过程发生异常';
      onActivity?.(`拉取失败：${msg}`);
      reply({
        ok: false,
        errorCode,
        errorMessage: msg,
      });
    }
  };

  const activate = () => {
    safeGmSet(GM_KEY_ACTIVE_PORTAL, owner);
    pushHeartbeat();
  };
  window.addEventListener('focus', activate);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) activate();
  });
  if (!document.hidden || !safeGmGet<string>(GM_KEY_ACTIVE_PORTAL, '')) {
    activate();
  } else {
    pushHeartbeat();
  }
  window.setInterval(pushHeartbeat, 4000);
  window.addEventListener('beforeunload', () => {
    if (!isActive()) return;
    safeGmSet(GM_KEY_ACTIVE_PORTAL, '');
    const st = adapter.getStatus();
    safeGmSet<BridgeHeartbeat>(GM_KEY_HEARTBEAT, {
      protocol: BRIDGE_PROTOCOL,
      version: SCRIPT_VERSION,
      schoolId: st.schoolId,
      portalUrl: location.origin + location.pathname,
      portalOnline: false,
      batchId: st.batchId,
      learnedTabs: st.learnedTabs,
      capturedCount: st.capturedCount,
      updatedAt: Date.now(),
    });
  });

  // Primary channel: GM value change event (do NOT filter on `remote`, which can be false on file:// <-> https://)
  try {
    GM_addValueChangeListener<BridgeRequest | null>(
      GM_KEY_REQUEST,
      (_name, _oldVal, req) => {
        void handleRequest(req);
      },
    );
  } catch {
    // Fallback poller below still guarantees delivery
  }

  // Fallback poller: guarantees delivery even if MV3 drops a GM change notification
  window.setInterval(() => {
    const req = safeGmGet<BridgeRequest | null>(GM_KEY_REQUEST, null);
    if (req) void handleRequest(req);
  }, 450);

  return { pushHeartbeat };
}

/**
 * Runs on the Web Planner tab (localhost / GitHub Pages / local file:// xuanke-planner.html)
 * ONLY when `<meta name="xuanke-planner-app" content="seu-xuanke-v1" />` is present.
 * Bridges page Main World `window.postMessage` <-> Tampermonkey `GM_*` cross-tab storage.
 */
export function startWebBridgeRelay(): boolean {
  const metaEl = document.querySelector('meta[name="xuanke-planner-app"]');
  if (metaEl?.getAttribute('content') !== BRIDGE_PROTOCOL) {
    return false;
  }

  const deliveredResponseIds = new Set<string>();
  const inflightRequestIds = new Set<string>();
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  const postToWeb = (message: Record<string, unknown>): void => {
    const envelope = {
      __xuankeChannel: BRIDGE_PROTOCOL,
      direction: 'tm->web',
      ...message,
    };
    // Primary: same-document CustomEvent with serialized JSON string (works across Main World <-> Isolated World on all browsers & file://)
    try {
      document.dispatchEvent(
        new CustomEvent(EVENT_TM_TO_WEB, { detail: JSON.stringify(envelope) }),
      );
    } catch {
      // fallback below
    }
    // Secondary: window.postMessage fallback
    window.postMessage(envelope, '*');
  };

  const emitCurrentHeartbeat = (): void => {
    const hb = safeGmGet<BridgeHeartbeat | null>(GM_KEY_HEARTBEAT, null);
    postToWeb({ type: 'BRIDGE_HEARTBEAT', heartbeat: hb, userscriptVersion: SCRIPT_VERSION });
  };

  const deliverResponse = (res: BridgeResponse | null | undefined): void => {
    if (!res || res.protocol !== BRIDGE_PROTOCOL || !res.requestId) return;
    if (deliveredResponseIds.has(res.requestId)) return;
    // Only forward responses corresponding to a request initiated by this tab
    if (!inflightRequestIds.has(res.requestId)) return;
    inflightRequestIds.delete(res.requestId);
    deliveredResponseIds.add(res.requestId);
    postToWeb({ type: 'BRIDGE_RESPONSE', response: res });
  };

  postToWeb({ type: 'BRIDGE_READY', userscriptVersion: SCRIPT_VERSION });
  emitCurrentHeartbeat();

  try {
    GM_addValueChangeListener<BridgeHeartbeat | null>(
      GM_KEY_HEARTBEAT,
      (_name, _oldVal, newVal) => {
        postToWeb({
          type: 'BRIDGE_HEARTBEAT',
          heartbeat: newVal,
          userscriptVersion: SCRIPT_VERSION,
        });
      },
    );

    GM_addValueChangeListener<BridgeResponse | null>(
      GM_KEY_RESPONSE,
      (_name, _oldVal, newVal) => {
        deliverResponse(newVal);
      },
    );
  } catch {
    // Fallback poll below covers heartbeat & response
  }

  // Lightweight poller: checks response while requests are in flight, plus refreshes heartbeat
  window.setInterval(() => {
    if (inflightRequestIds.size > 0) {
      const res = safeGmGet<BridgeResponse | null>(GM_KEY_RESPONSE, null);
      deliverResponse(res);
    }
  }, 300);

  window.setInterval(() => {
    emitCurrentHeartbeat();
  }, 3000);

  const handleWebCommand = (data: Record<string, unknown> | null): void => {
    if (
      !data ||
      data.__xuankeChannel !== BRIDGE_PROTOCOL ||
      data.direction !== 'web->tm'
    ) {
      return;
    }

    if (data.type === 'HANDSHAKE') {
      postToWeb({ type: 'BRIDGE_READY', userscriptVersion: SCRIPT_VERSION });
      emitCurrentHeartbeat();
      return;
    }

    if (data.type === 'BRIDGE_REQUEST' && data.request) {
      const req = data.request as BridgeRequest;
      if (inflightRequestIds.has(req.requestId)) return;
      inflightRequestIds.add(req.requestId);
      safeGmSet(GM_KEY_REQUEST, req);
    }
  };

  // Primary listener: same-document CustomEvent (no window Proxy mismatch!)
  document.addEventListener(EVENT_WEB_TO_TM, (ev: Event) => {
    try {
      const detail = (ev as CustomEvent<string>).detail;
      if (typeof detail === 'string') {
        handleWebCommand(JSON.parse(detail) as Record<string, unknown>);
      }
    } catch {
      // ignore malformed event
    }
  });

  // Secondary listener: postMessage (accept both sandbox `window` and page `unsafeWindow`)
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window && event.source !== pageWin) return;
    handleWebCommand(event.data as Record<string, unknown> | null);
  });

  return true;
}
