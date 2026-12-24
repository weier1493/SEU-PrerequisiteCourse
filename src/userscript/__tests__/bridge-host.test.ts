import { describe, expect, it, vi } from 'vitest';
import {
  BRIDGE_PROTOCOL,
  type BridgeHeartbeat,
  type BridgeRequest,
  type BridgeResponse,
} from '@core/schema';
import type { PortalAdapter } from '../adapters/types';
import { startPortalBridgeHost } from '../bridge-host';

function createMockAdapter(batchId: string): PortalAdapter {
  return {
    schoolId: 'seu',
    schoolName: '东南大学',
    matchesLocation: () => true,
    installNetworkTap: () => {},
    getStatus: () => ({
      schoolId: 'seu',
      schoolName: '东南大学',
      batchId,
      learnedTabs: ['recommended'],
      capturedCount: 1,
    }),
    fetchStage1: vi.fn(),
    fetchStage2: vi.fn(),
    exportCapturedSnapshot: vi.fn(),
    exportAnonymizedProbe: vi.fn(),
  };
}

interface SimulatedTab {
  batchId: string;
  fireWindowEvent: (event: string) => void;
  setHidden: (hidden: boolean) => void;
  pushHeartbeat: () => void;
}

describe('portal bridge multi-tab ownership', () => {
  it('clears owner on beforeunload so another open tab takes over seamlessly, while ignoring background tabs when an active tab is live', async () => {
    const gmStore = new Map<string, unknown>();
    const gmListeners = new Map<
      string,
      Array<{ id: number; cb: (name: string, oldVal: unknown, newVal: unknown) => void }>
    >();
    let nextListenerId = 1;
    let activeMountingListenerIds: number[] = [];

    vi.stubGlobal('GM_getValue', <T,>(key: string, fallback: T): T =>
      gmStore.has(key) ? (gmStore.get(key) as T) : fallback,
    );
    vi.stubGlobal('GM_setValue', (key: string, val: unknown) => {
      const prev = gmStore.get(key);
      gmStore.set(key, val);
      for (const entry of [...(gmListeners.get(key) ?? [])]) {
        entry.cb(key, prev, val);
      }
    });
    vi.stubGlobal(
      'GM_addValueChangeListener',
      (key: string, cb: (name: string, oldVal: unknown, newVal: unknown) => void) => {
        const id = nextListenerId++;
        const list = gmListeners.get(key) ?? [];
        list.push({ id, cb });
        gmListeners.set(key, list);
        activeMountingListenerIds.push(id);
        return id;
      },
    );
    vi.stubGlobal('location', {
      origin: 'https://newxk.urp.seu.edu.cn',
      pathname: '/xsxk/elective/grablessons',
    });

    const mountTab = (batchId: string, hidden: boolean): SimulatedTab => {
      const winHandlers = new Map<string, Array<() => void>>();
      const docHandlers = new Map<string, Array<() => void>>();
      const docState = {
        hidden,
        addEventListener: (ev: string, cb: () => void) => {
          const list = docHandlers.get(ev) ?? [];
          list.push(cb);
          docHandlers.set(ev, list);
        },
      };
      const winState = {
        addEventListener: (ev: string, cb: () => void) => {
          const list = winHandlers.get(ev) ?? [];
          list.push(cb);
          winHandlers.set(ev, list);
        },
        setInterval: vi.fn(() => 1),
      };

      vi.stubGlobal('window', winState);
      vi.stubGlobal('document', docState);

      activeMountingListenerIds = [];
      const { pushHeartbeat } = startPortalBridgeHost(createMockAdapter(batchId));
      const tabListenerIds = new Set(activeMountingListenerIds);

      return {
        batchId,
        fireWindowEvent: (ev: string) => {
          for (const cb of winHandlers.get(ev) ?? []) cb();
          if (ev === 'beforeunload') {
            for (const [k, list] of gmListeners.entries()) {
              gmListeners.set(
                k,
                list.filter((entry) => !tabListenerIds.has(entry.id)),
              );
            }
          }
        },
        setHidden: (nextHidden: boolean) => {
          docState.hidden = nextHidden;
          for (const cb of docHandlers.get('visibilitychange') ?? []) cb();
        },
        pushHeartbeat,
      };
    };

    const sendPing = async (requestId: string): Promise<BridgeResponse | undefined> => {
      const req: BridgeRequest = {
        protocol: BRIDGE_PROTOCOL,
        requestId,
        action: 'PING',
        timestamp: Date.now(),
      };
      GM_setValue('xuanke_bridge_request_v1', req);
      await Promise.resolve();
      return gmStore.get('xuanke_bridge_response_v1') as BridgeResponse | undefined;
    };

    try {
      // 1) Tab A opens visible and owns the bridge
      const tabA = mountTab('round-a', false);
      expect((gmStore.get('xuanke_bridge_heartbeat_v1') as BridgeHeartbeat).batchId).toBe('round-a');
      expect((await sendPing('req-1'))?.heartbeat?.batchId).toBe('round-a');

      // 2) Tab B opens visible and becomes the active owner
      const tabB = mountTab('round-b', false);
      expect((gmStore.get('xuanke_bridge_heartbeat_v1') as BridgeHeartbeat).batchId).toBe('round-b');
      expect((await sendPing('req-2'))?.heartbeat?.batchId).toBe('round-b');

      // 3) Background Tab C opens while Tab B is live -> must NOT steal ownership
      const tabC = mountTab('round-c', true);
      expect((gmStore.get('xuanke_bridge_heartbeat_v1') as BridgeHeartbeat).batchId).toBe('round-b');
      expect((await sendPing('req-3'))?.heartbeat?.batchId).toBe('round-b');

      // 4) Tab B closes cleanly (beforeunload) -> clears owner; Tab A auto-takes over on next PING without refocusing!
      tabB.fireWindowEvent('beforeunload');
      expect(gmStore.get('xuanke_active_portal_v1')).toBe('');
      expect((gmStore.get('xuanke_bridge_heartbeat_v1') as BridgeHeartbeat).portalOnline).toBe(false);

      const resAfterClose = await sendPing('req-4');
      expect(resAfterClose?.ok).toBe(true);
      expect(resAfterClose?.heartbeat?.batchId).toBe('round-a');
      expect(resAfterClose?.heartbeat?.portalOnline).toBe(true);

      // 5) Focusing Tab C transfers ownership cleanly to Tab C
      tabC.setHidden(false);
      expect((gmStore.get('xuanke_bridge_heartbeat_v1') as BridgeHeartbeat).batchId).toBe('round-c');
      expect((await sendPing('req-5'))?.heartbeat?.batchId).toBe('round-c');

      // Keep tabA referenced so unused lint stays clean
      tabA.pushHeartbeat();
      expect((gmStore.get('xuanke_bridge_heartbeat_v1') as BridgeHeartbeat).batchId).toBe('round-c');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
