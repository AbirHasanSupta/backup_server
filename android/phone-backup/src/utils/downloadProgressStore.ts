import { useEffect, useState } from 'react';
import {
  showDownloadProgressNotification,
  showDownloadCompleteNotification,
  dismissDownloadNotification,
} from '../../notificationService';

export type DownloadProgressStatus =
  | 'preparing'
  | 'downloading'
  | 'success'
  | 'warning'
  | 'error'
  | 'info';

export type DownloadProgressState = {
  id: number;
  status: DownloadProgressStatus;
  current: number;
  total: number;
  fileName: string;
  bytesWritten: number;
  bytesTotal: number;
  percent: number;
  message: string;
};

type Listener = (state: DownloadProgressState | null) => void;

let currentState: DownloadProgressState | null = null;
let sessionSeq = 0;
let autoDismissTimer: ReturnType<typeof setTimeout> | null = null;
let lastNotifAt = 0;
let lastNotifKey = '';
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((fn) => fn(currentState));
}

function clearDismissTimer() {
  if (autoDismissTimer) {
    clearTimeout(autoDismissTimer);
    autoDismissTimer = null;
  }
}

function computePercent(
  current: number,
  total: number,
  bytesWritten: number,
  bytesTotal: number,
): number {
  if (total <= 0) return 0;
  const fileFraction = bytesTotal > 0 ? Math.min(Math.max(bytesWritten / bytesTotal, 0), 1) : 0;
  return Math.max(0, Math.min(100, Math.round(((current + fileFraction) / total) * 100)));
}

function pushProgressNotification(state: DownloadProgressState, force = false) {
  // Never emit a trailing "Downloading 100%" notification when the last file finishes;
  // finishDownloadProgress emits the single authoritative completion notification.
  if (state.current >= state.total) return;
  const now = Date.now();
  const displayIndex = Math.min(state.current + 1, Math.max(1, state.total));
  const bucket = Math.floor(state.percent / 5) * 5;
  const key = `${state.total}:${displayIndex}:${state.fileName}:${bucket}`;
  if (!force && (key === lastNotifKey || now - lastNotifAt < 750)) return;
  lastNotifAt = now;
  lastNotifKey = key;
  void showDownloadProgressNotification(displayIndex, state.total, state.fileName, state.percent);
}

export function getDownloadProgress(): DownloadProgressState | null {
  return currentState;
}

export function subscribeDownloadProgress(listener: Listener): () => void {
  listeners.add(listener);
  listener(currentState);
  return () => {
    listeners.delete(listener);
  };
}

export function useDownloadProgress(): DownloadProgressState | null {
  const [state, setState] = useState<DownloadProgressState | null>(currentState);
  useEffect(() => subscribeDownloadProgress(setState), []);
  return state;
}

export function startDownloadProgress(opts: {
  total: number;
  fileName?: string;
  message?: string;
}): number {
  clearDismissTimer();
  const id = ++sessionSeq;
  const total = Math.max(1, opts.total);
  lastNotifAt = 0;
  lastNotifKey = '';
  currentState = {
    id,
    status: 'preparing',
    current: 0,
    total,
    fileName: opts.fileName || 'Preparing…',
    bytesWritten: 0,
    bytesTotal: 0,
    percent: 0,
    message: opts.message || (total > 1 ? `Preparing ${total} items…` : 'Preparing download…'),
  };
  emit();
  pushProgressNotification(currentState, true);
  return id;
}

export function updateDownloadProgress(
  id: number,
  opts: {
    current: number;
    total?: number;
    fileName?: string;
    bytesWritten?: number;
    bytesTotal?: number;
    message?: string;
  },
) {
  if (!currentState || currentState.id !== id) return;
  const total = Math.max(1, opts.total ?? currentState.total);
  const current = Math.max(0, Math.min(opts.current, total));
  const fileName = opts.fileName ?? currentState.fileName;
  const bytesWritten = Math.max(0, opts.bytesWritten ?? currentState.bytesWritten);
  const rawTotal = opts.bytesTotal ?? currentState.bytesTotal;
  const bytesTotal = rawTotal > 0 ? rawTotal : 0;
  const percent = computePercent(current, total, bytesWritten, bytesTotal);
  const isNewFile = fileName !== currentState.fileName || current !== currentState.current;
  const label =
    opts.message ||
    (total > 1
      ? `Saving ${Math.min(current + 1, total)} of ${total}`
      : 'Saving to gallery');

  currentState = {
    ...currentState,
    status: 'downloading',
    current,
    total,
    fileName,
    bytesWritten,
    bytesTotal,
    percent,
    message: label,
  };
  emit();
  pushProgressNotification(currentState, isNewFile);
}

export function finishDownloadProgress(
  id: number,
  opts: {
    status: 'success' | 'warning' | 'error' | 'info';
    message: string;
    durationMs?: number;
    notify?: boolean;
  },
) {
  if (!currentState || currentState.id !== id) return;
  clearDismissTimer();
  currentState = {
    ...currentState,
    status: opts.status,
    percent: opts.status === 'success' ? 100 : currentState.percent,
    message: opts.message,
  };
  emit();

  if (opts.notify !== false) {
    const notifStatus =
      opts.status === 'error' ? 'error' : opts.status === 'warning' ? 'warning' : 'success';
    void showDownloadCompleteNotification(opts.message, notifStatus);
  } else {
    void dismissDownloadNotification();
  }

  const duration = opts.durationMs ?? (opts.status === 'error' ? 3200 : 2400);
  if (duration > 0) {
    autoDismissTimer = setTimeout(() => {
      autoDismissTimer = null;
      if (currentState && currentState.id === id) {
        currentState = null;
        emit();
      }
    }, duration);
  }
}

export function dismissDownloadProgress(id?: number, opts?: { dismissNotification?: boolean }) {
  if (id != null && (!currentState || currentState.id !== id)) return;
  clearDismissTimer();
  currentState = null;
  if (opts?.dismissNotification) {
    void dismissDownloadNotification();
  }
  emit();
}
