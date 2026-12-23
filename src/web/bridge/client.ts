import {
  BRIDGE_PROTOCOL,
  type BridgeAction,
  type BridgeHeartbeat,
  type BridgeRequest,
  type BridgeResponse,
  type CourseSnapshot,
  type SchemaProbeReport,
  type Stage2FetchResult,
  type Stage2FilterQuery,
} from '@core/schema';

const EVENT_WEB_TO_TM = 'xuanke-bridge:web->tm';
const EVENT_TM_TO_WEB = 'xuanke-bridge:tm->web';

export interface BridgeClientState {
  userscriptInstalled: boolean;
  userscriptVersion: string | null;
  portalOnline: boolean;
  heartbeat: BridgeHeartbeat | null;
  isFileProtocol: boolean;
}

type StateListener = (state: BridgeClientState) => void;

// Chrome/Edge throttle background-tab setInterval to 60s, so keep a generous 3-minute stale window
// (tab close still marks portalOnline=false immediately via beforeunload).
const HEARTBEAT_STALE_MS = 180_000;

export class XuankeBridgeClient {
  private state: BridgeClientState = {
    userscriptInstalled: false,
    userscriptVersion: null,
    portalOnline: false,
    heartbeat: null,
    isFileProtocol: typeof window !== 'undefined' && window.location.protocol === 'file:',
  };

  private listeners = new Set<StateListener>();
  private pending = new Map<
    string,
    { resolve: (res: BridgeResponse) => void; reject: (err: Error) => void; timer: number }
  >();
  // Serialize outgoing RPC calls so concurrent pulls/pings never overwrite the single GM_KEY_REQUEST slot
  private rpcQueue: Promise<unknown> = Promise.resolve();
  private staleTimer: number | null = null;
  private mounted = false;

  mount(): void {
    if (this.mounted || typeof window === 'undefined') return;
    this.mounted = true;

    document.addEventListener(EVENT_TM_TO_WEB, this.handleCustomEvent);
    window.addEventListener('message', this.handleMessage);
    this.sendHandshake();
    window.setTimeout(() => this.sendHandshake(), 500);
    window.setTimeout(() => this.sendHandshake(), 1500);

    this.staleTimer = window.setInterval(() => {
      if (this.state.heartbeat && this.state.portalOnline) {
        const age = Date.now() - this.state.heartbeat.updatedAt;
        if (age > HEARTBEAT_STALE_MS) {
          this.updateState({ portalOnline: false });
        }
      }
    }, 3000);
  }

  unmount(): void {
    if (!this.mounted || typeof window === 'undefined') return;
    this.mounted = false;
    document.removeEventListener(EVENT_TM_TO_WEB, this.handleCustomEvent);
    window.removeEventListener('message', this.handleMessage);
    if (this.staleTimer !== null) {
      window.clearInterval(this.staleTimer);
      this.staleTimer = null;
    }
  }

  getState(): BridgeClientState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitToUserscript(payload: Record<string, unknown>): void {
    if (typeof window === 'undefined') return;
    const envelope = {
      __xuankeChannel: BRIDGE_PROTOCOL,
      direction: 'web->tm',
      ...payload,
    };
    // Primary: same-document CustomEvent (immune to Tampermonkey sandbox window Proxy mismatch)
    document.dispatchEvent(
      new CustomEvent(EVENT_WEB_TO_TM, { detail: JSON.stringify(envelope) }),
    );
    // Secondary: postMessage fallback
    window.postMessage(envelope, '*');
  }

  sendHandshake(): void {
    this.emitToUserscript({ type: 'HANDSHAKE' });
  }

  private updateState(patch: Partial<BridgeClientState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  private processIncoming(data: Record<string, unknown> | null): void {
    if (!data || data.__xuankeChannel !== BRIDGE_PROTOCOL || data.direction !== 'tm->web') {
      return;
    }

    if (data.type === 'BRIDGE_READY') {
      this.updateState({
        userscriptInstalled: true,
        userscriptVersion: String(data.userscriptVersion ?? '1.0.3'),
      });
      return;
    }

    if (data.type === 'BRIDGE_HEARTBEAT') {
      const hb = (data.heartbeat as BridgeHeartbeat | null) ?? null;
      const fresh = Boolean(
        hb && hb.portalOnline && Date.now() - hb.updatedAt <= HEARTBEAT_STALE_MS,
      );
      this.updateState({
        userscriptInstalled: true,
        userscriptVersion: String(
          data.userscriptVersion ?? this.state.userscriptVersion ?? '1.0.3',
        ),
        heartbeat: hb,
        portalOnline: fresh,
      });
      return;
    }

    if (data.type === 'BRIDGE_RESPONSE' && data.response) {
      const res = data.response as BridgeResponse;
      const entry = this.pending.get(res.requestId);
      if (entry) {
        window.clearTimeout(entry.timer);
        this.pending.delete(res.requestId);
        entry.resolve(res);
      }
    }
  }

  private handleCustomEvent = (event: Event): void => {
    try {
      const raw = (event as CustomEvent<string>).detail;
      if (typeof raw === 'string') {
        this.processIncoming(JSON.parse(raw) as Record<string, unknown>);
      }
    } catch {
      // ignore malformed event
    }
  };

  private handleMessage = (event: MessageEvent): void => {
    if (event.source !== window) return;
    this.processIncoming(event.data as Record<string, unknown> | null);
  };

  private executeCall(
    action: BridgeAction,
    payload?: Stage2FilterQuery,
    timeoutMs = 25_000,
  ): Promise<BridgeResponse> {
    if (!this.state.userscriptInstalled) {
      return Promise.reject(
        new Error(
          this.state.isFileProtocol
            ? '未检测到油猴桥接：请在扩展设置中为 Tampermonkey 勾选「允许访问文件网址」后刷新本页'
            : '未检测到油猴桥接：请确认已安装 Tampermonkey 并启用 seu-xuanke-bridge.user.js',
        ),
      );
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const req: BridgeRequest = {
      protocol: BRIDGE_PROTOCOL,
      requestId,
      action,
      payload,
      timestamp: Date.now(),
    };

    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('等待选课页响应超时：请确认东大选课页面已打开且油猴脚本已更新到最新版本'));
      }, timeoutMs);

      this.pending.set(requestId, { resolve, reject, timer });
      this.emitToUserscript({ type: 'BRIDGE_REQUEST', request: req });
    });
  }

  private call(
    action: BridgeAction,
    payload?: Stage2FilterQuery,
    timeoutMs = 25_000,
  ): Promise<BridgeResponse> {
    const run = this.rpcQueue.then(() => this.executeCall(action, payload, timeoutMs));
    this.rpcQueue = run.catch(() => {
      // Keep the queue alive even if a prior request failed or timed out
    });
    return run;
  }

  async ping(): Promise<BridgeHeartbeat> {
    const res = await this.call('PING', undefined, 5000);
    if (!res.ok || !res.heartbeat) {
      throw new Error(res.errorMessage || 'PING 失败');
    }
    this.updateState({
      heartbeat: res.heartbeat,
      portalOnline: Boolean(res.heartbeat.portalOnline),
    });
    return res.heartbeat;
  }

  async fetchStage1(): Promise<CourseSnapshot> {
    const res = await this.call('FETCH_STAGE1');
    if (!res.ok || !res.snapshot) {
      throw new Error(res.errorMessage || '第 1 阶段拉取失败');
    }
    return res.snapshot;
  }

  async fetchStage2(query: Stage2FilterQuery): Promise<Stage2FetchResult> {
    const res = await this.call('FETCH_STAGE2', query, 45_000);
    if (!res.ok || !res.stage2) {
      throw new Error(res.errorMessage || '第 2 阶段拉取失败');
    }
    return res.stage2;
  }

  async exportProbe(): Promise<SchemaProbeReport> {
    const res = await this.call('EXPORT_PROBE', undefined, 10_000);
    if (!res.ok || !res.probe) {
      throw new Error(res.errorMessage || '获取脱敏接口样本失败');
    }
    return res.probe;
  }
}

export const bridgeClient = new XuankeBridgeClient();
