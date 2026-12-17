import type { ParkingEntry, ParkingSettings } from '../types/parking';
import { getAuthToken } from './api';

export type RealtimeEventType =
  | 'entry_created'
  | 'entry_updated'
  | 'entry_deleted'
  | 'entries_synced'
  | 'drive_sync_updated'
  | 'settings_updated'
  | 'data_cleared'
  | 'day_rollover'
  | 'staff_updated'
  | 'permissions_updated';

export interface RealtimeEventPayload {
  type: RealtimeEventType;
  at?: string;
  entry?: ParkingEntry;
  entryId?: number;
  settings?: ParkingSettings;
  count?: number;
  deletedEntries?: number;
  resetAt?: string;
  pktDate?: string;
  previousPktDate?: string;
  action?: string;
  staffId?: number;
}

type Listener = (event: RealtimeEventPayload) => void;
type StatusListener = (connected: boolean) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<StatusListener>();
let sseConnected = false;
let activeController: AbortController | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let streamGeneration = 0;
let retryAttempt = 0;
let streamEnabled = false;

function setSseConnected(next: boolean): void {
  if (sseConnected === next) return;
  sseConnected = next;
  for (const cb of statusListeners) {
    try {
      cb(next);
    } catch {
      // ignore listener error
    }
  }
}

export function isRealtimeConnected(): boolean {
  return sseConnected;
}

export function subscribeRealtimeConnectionStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(sseConnected);
  return () => {
    statusListeners.delete(listener);
  };
}

export function subscribeRealtimeEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitEvent(event: RealtimeEventPayload): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // keep other subscribers healthy
    }
  }
}

export function stopRealtimeStream(): void {
  streamEnabled = false;
  streamGeneration++;
  setSseConnected(false);
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
}

async function connectLoop(generation: number): Promise<void> {
  if (!streamEnabled || generation !== streamGeneration) return;
  const token = getAuthToken();
  if (!token) return;

  const controller = new AbortController();
  activeController = controller;

  try {
    const res = await fetch('/api/events', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      cache: 'no-store',
      signal: controller.signal,
    });

    if (generation !== streamGeneration || !streamEnabled) return;

    if (res.status === 401 || res.status === 403) {
      // Stop reconnecting if session is unauthorized
      return;
    }

    if (!res.ok || !res.body) {
      throw new Error(`SSE HTTP ${res.status}`);
    }

    retryAttempt = 0;
    setSseConnected(true);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (streamEnabled && generation === streamGeneration) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split(/\r?\n\r?\n/);
      buffer = chunks.pop() || '';

      for (const chunk of chunks) {
        if (!chunk.trim()) continue;
        let eventName = '';
        const dataLines: string[] = [];
        for (const rawLine of chunk.split(/\r?\n/)) {
          if (rawLine.startsWith(':')) continue;
          if (rawLine.startsWith('event:')) {
            eventName = rawLine.slice(6).trim();
          } else if (rawLine.startsWith('data:')) {
            dataLines.push(rawLine.slice(5).trim());
          }
        }
        if (!dataLines.length || eventName === 'connected') continue;
        try {
          const parsed = JSON.parse(dataLines.join('\n')) as RealtimeEventPayload;
          const type = (parsed.type || eventName) as RealtimeEventType;
          if (
            type === 'entry_created' ||
            type === 'entry_updated' ||
            type === 'entry_deleted' ||
            type === 'entries_synced' ||
            type === 'drive_sync_updated' ||
            type === 'settings_updated' ||
            type === 'data_cleared' ||
            type === 'day_rollover' ||
            type === 'staff_updated' ||
            type === 'permissions_updated'
          ) {
            emitEvent({ ...parsed, type });
          }
        } catch {
          // ignore malformed SSE data
        }
      }
    }
  } catch {
    // reconnect on transient network drop
  } finally {
    setSseConnected(false);
    if (activeController === controller) {
      activeController = null;
    }
  }

  if (!streamEnabled || generation !== streamGeneration) return;
  const delayMs = Math.min(10000, 500 * Math.pow(1.6, retryAttempt));
  retryAttempt++;
  reconnectTimer = setTimeout(() => {
    void connectLoop(generation);
  }, delayMs);
}

let onlineHookRegistered = false;
function ensureOnlineHook(): void {
  if (onlineHookRegistered || typeof window === 'undefined') return;
  onlineHookRegistered = true;
  window.addEventListener('online', () => {
    if (streamEnabled) {
      reconnectRealtimeStreamNow();
    }
  });
}

export function startRealtimeStream(): void {
  if (!getAuthToken()) return;
  ensureOnlineHook();
  if (activeController && streamEnabled) return;
  stopRealtimeStream();
  streamEnabled = true;
  retryAttempt = 0;
  const gen = streamGeneration;
  void connectLoop(gen);
}

export function reconnectRealtimeStreamNow(): void {
  if (!getAuthToken()) return;
  ensureOnlineHook();
  if (!streamEnabled) {
    startRealtimeStream();
    return;
  }
  if (!activeController) {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    retryAttempt = 0;
    const gen = ++streamGeneration;
    void connectLoop(gen);
  }
}
