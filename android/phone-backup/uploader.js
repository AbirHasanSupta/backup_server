import * as FileSystem from 'expo-file-system/legacy';
import { DeviceEventEmitter } from 'react-native';
import {
  getServerIp,
  getApiKey,
  getServerPort,
  getDeviceId,
  getDeviceToken,
  getUsername,
  setUsername,
  getConnectionMode,
  getNotificationPrefs,
  getSyncHiddenFiles,
  resolveReachableServer,
  applyServerUploadCacheRecovery,
  saveServerProfile,
  formatHostForUrl,
  isPrivateNetworkAddress,
} from './settings';
import { getPendingShareNotifications, markShareNotificationsSeen } from './downloader';
import { showNewSharePostNotification } from './notificationService';
import { hasHiddenPathSegment, isHiddenName, isUploadableName } from './scanner';

function isNetworkError(err) {
  // AbortError is an intentional cancel (user timeout or explicit abort) — not a mesh roaming
  // failure. Do not trigger failover for these; let the caller handle them explicitly.
  if (err?.name === 'AbortError' || err?.code === 20 /* DOMException.ABORT_ERR */) return false;

  const msg = (err?.message || String(err || '')).toLowerCase();
  return (
    msg.includes('network request failed') ||
    msg.includes('fetch failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('econnrefused') ||
    msg.includes('noroutetohost') ||
    msg.includes('socketexception') ||
    msg.includes('host unreachable') ||
    msg.includes('failed to connect') ||
    msg.includes('software caused connection abort') ||
    msg.includes('connection refused') ||
    msg.includes('connection reset') ||
    msg.includes('econnreset') ||
    msg.includes('broken pipe') ||
    msg.includes('unexpected end of stream') ||
    msg.includes('unknownhost') ||
    msg.includes('enotfound')
  );
}

async function withAutoFailover(action) {
  try {
    return await action();
  } catch (err) {
    if (isNetworkError(err)) {
      console.log('[Uploader] Network error encountered. Attempting mesh failover re-resolution (pass 1)...');
      // Pass 1: Quick retry after 350ms to allow mesh association to stabilize
      await new Promise((r) => setTimeout(r, 350));
      let resolved = await resolveReachableServer({ timeoutMs: 2000 }).catch(() => ({ ok: false }));
      if (resolved.ok) {
        console.log(`[Uploader] Re-executing request against reachable server IP (pass 1): ${resolved.ip}`);
        try {
          return await action();
        } catch (retryErr) {
          if (!isNetworkError(retryErr)) throw retryErr;
        }
      }

      // Pass 2: Forced candidate resolution after 600ms delay (no blind subnet sweeps)
      console.log('[Uploader] Attempting forced mesh failover candidate re-resolution (pass 2)...');
      await new Promise((r) => setTimeout(r, 600));
      resolved = await resolveReachableServer({ force: true, timeoutMs: 2000, subnetSweep: false }).catch(() => ({ ok: false }));
      if (resolved.ok) {
        console.log(`[Uploader] Re-executing request against reachable server IP (pass 2): ${resolved.ip}`);
        return await action();
      }
    }
    throw err;
  }
}

/**
 * Converts a raw native / network exception into a short, human-readable
 * message that is safe to display in the app UI.
 * Technical details (module names, stack traces, rejected-promise noise) are
 * stripped out so users never see "ExponentFileSystem.uploadAsync has been
 * rejected" or similar internal strings.
 */
function toUserFriendlyError(err) {
  const raw = (err?.message || String(err || '')).trim();

  // Content type / MIME type resolution errors
  if (
    raw.includes('guessContentTypeFromName') ||
    raw.includes('guessContentType') ||
    raw.includes('must not be null')
  ) {
    return 'File format error — unable to determine file type for upload';
  }

  // Null pointer / reference errors
  if (
    raw.includes('NullPointerException') ||
    raw.includes('null reference') ||
    raw.includes('cannot read property') ||
    raw.includes('undefined is not')
  ) {
    return 'File error — unable to read file details';
  }

  // Native module rejection noise — never show technical class names or method calls
  if (
    raw.includes('ExponentFileSystem') ||
    raw.includes('uploadAsync') ||
    raw.includes('has been rejected') ||
    raw.includes('NativeModule') ||
    raw.includes('Invariant Violation')
  ) {
    const caused = raw.match(/(?:Caused by|caused by)[:\s]+(.+?)(?:\n|$)/i);
    if (caused && caused[1]) {
      return toUserFriendlyError({ message: caused[1] });
    }
    return 'File could not be uploaded (inaccessible or removed)';
  }

  // Java / Android exception class names
  if (raw.includes('FileNotFoundException') || raw.includes('ENOENT') || raw.includes('No such file')) {
    return 'File not found — it may have been moved or deleted';
  }
  if (raw.includes('SecurityException') || raw.includes('Permission') || raw.includes('EPERM') || raw.includes('EACCES')) {
    return 'Permission denied — check folder access in Settings';
  }
  if (raw.includes('SocketException') || raw.includes('ConnectException') || raw.includes('ECONNREFUSED') || raw.includes('ECONNRESET') || raw.includes('ETIMEDOUT') || raw.includes('Network')) {
    return 'Network error — check Wi-Fi and server connection';
  }
  if (raw.includes('OutOfMemory') || raw.includes('ENOMEM')) {
    return 'Not enough memory to upload this file';
  }
  if (raw.includes('IOException')) {
    return 'File read error — the file may be corrupted or in use';
  }

  // Catch-all for code-level/technical errors
  if (/java\.|android\.|com\.|Exception|TypeError|ReferenceError|IllegalState|IllegalArgument|NullPointer|Method|Class/i.test(raw)) {
    return 'File could not be uploaded — system error';
  }

  // Generic long messages: truncate to keep them readable
  if (raw.length > 120) {
    return raw.substring(0, 117).replace(/\n.*$/, '').trim() + '…';
  }

  return raw || 'Upload failed';
}



async function readJsonResponse(res, context) {
  try {
    return await res.json();
  } catch {
    throw new Error(`${context}: invalid server response`);
  }
}

function parseUploadBody(body) {
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw new Error('Upload succeeded but the server returned invalid JSON');
  }
}

// Native uploadAsync is ideal for small media, while fixed-size pieces make
// multi-gigabyte videos recoverable after Wi-Fi roaming or process death.
// This size keeps the base64 bridge allocation below roughly 11 MiB per chunk.
const RESUMABLE_UPLOAD_THRESHOLD_BYTES = 64 * 1024 * 1024;
const RESUMABLE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

function stableUploadId(deviceId, item, size) {
  // Two independent 32-bit FNV-1a passes give a stable, filesystem-safe
  // session key without persisting a second client-side upload database.
  const source = `${deviceId}\u0000${item.relativePath}\u0000${item.modifiedTime}\u0000${size}\u0000${item.id || ''}`;
  let first = 0x811c9dc5;
  let second = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    first ^= source.charCodeAt(index);
    first = Math.imul(first, 0x01000193) >>> 0;
    second ^= source.charCodeAt(source.length - 1 - index);
    second = Math.imul(second, 0x01000193) >>> 0;
  }
  return `upload_${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

async function resumableResponse(url, options, context) {
  const response = await fetch(url, options);
  const body = await readJsonResponse(response, context);
  if (!response.ok) {
    const error = new Error(body.detail || `${context} (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function uploadResumableFile(cacheUri, item, size, onProgress) {
  const { deviceId } = await getServerConfig();
  const totalChunks = Math.ceil(size / RESUMABLE_UPLOAD_CHUNK_BYTES);
  const uploadId = stableUploadId(deviceId, item, size);
  const safeName = (item.name || item.relativePath.split('/').pop() || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  const chunkUri = `${FileSystem.cacheDirectory}${uploadId}_${safeName}.part`;

  try {
    const statusBody = await withAutoFailover(async () => {
      const { serverIp, apiKey, serverPort, deviceId: currentDeviceId } = await getServerConfig();
      const host = formatHostForUrl(serverIp);
      const params = new URLSearchParams({
        total_chunks: String(totalChunks),
        device_id: currentDeviceId,
      });
      return resumableResponse(
        `http://${host}:${serverPort}/upload/chunk/${encodeURIComponent(uploadId)}?${params.toString()}`,
        { headers: { Authorization: `Bearer ${apiKey}` } },
        'Resumable upload status failed'
      );
    });

    const received = new Set(
      Array.isArray(statusBody.received_chunks)
        ? statusBody.received_chunks.filter((index) => Number.isInteger(index) && index >= 0 && index < totalChunks)
        : []
    );
    let progressBytes = 0;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const offset = chunkIndex * RESUMABLE_UPLOAD_CHUNK_BYTES;
      const length = Math.min(RESUMABLE_UPLOAD_CHUNK_BYTES, size - offset);
      if (received.has(chunkIndex)) {
        progressBytes += length;
        continue;
      }

      // The Expo SDK 57 legacy API supports byte positions and lengths.  We
      // use it only for bounded pieces; the native upload path sends exact
      // bytes without converting the entire video through JavaScript.
      const base64 = await FileSystem.readAsStringAsync(cacheUri, {
        encoding: FileSystem.EncodingType?.Base64 || 'base64',
        position: offset,
        length,
      });
      await FileSystem.writeAsStringAsync(chunkUri, base64, {
        encoding: FileSystem.EncodingType?.Base64 || 'base64',
      });

      await withAutoFailover(async () => {
        const { serverIp, apiKey, serverPort, deviceId: currentDeviceId } = await getServerConfig();
        const host = formatHostForUrl(serverIp);
        const params = new URLSearchParams({
          upload_id: uploadId,
          chunk_index: String(chunkIndex),
          total_chunks: String(totalChunks),
          device_id: currentDeviceId,
        });
        const response = await FileSystem.uploadAsync(
          `http://${host}:${serverPort}/upload/chunk?${params.toString()}`,
          chunkUri,
          {
            httpMethod: 'POST',
            uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
            mimeType: 'application/octet-stream',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/octet-stream',
            },
          }
        );
        if (response.status < 200 || response.status >= 300) {
          let detail = '';
          try { detail = parseUploadBody(response.body).detail || ''; } catch {}
          const error = new Error(detail || `Chunk upload failed (${response.status})`);
          error.status = response.status;
          throw error;
        }
      });
      progressBytes += length;
      onProgress?.(Math.min(progressBytes, size));
    }

    return await withAutoFailover(async () => {
      const { serverIp, apiKey, serverPort, deviceId: currentDeviceId } = await getServerConfig();
      const host = formatHostForUrl(serverIp);
      return resumableResponse(
        `http://${host}:${serverPort}/upload/complete`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            upload_id: uploadId,
            relative_path: item.relativePath,
            total_chunks: totalChunks,
            modified_time: item.modifiedTime,
            size,
            external_id: item.id || null,
            sha256: item.sha256 || null,
            device_id: currentDeviceId,
          }),
        },
        'Resumable upload completion failed'
      );
    });
  } finally {
    await FileSystem.deleteAsync(chunkUri, { idempotent: true }).catch(() => {});
  }
}

async function getServerConfig() {
  const [serverIp, apiKey, serverPort, deviceId, deviceToken] = await Promise.all([
    getServerIp(),
    getApiKey(),
    getServerPort(),
    getDeviceId(),
    getDeviceToken(),
  ]);

  if (!serverIp) throw new Error('No server IP configured');
  return { serverIp, apiKey: deviceToken || apiKey, serverPort, deviceId };
}

function removedDeviceError() {
  const err = new Error('This phone was removed from the desktop app. Reconnect from Settings to resume backup.');
  err.statusCode = 403;
  err.errorCode = 'auth';
  return err;
}

function classifyCopyErrorCode(err) {
  const msg = String(err?.message || '').toLowerCase();
  if (/enoent|no such file|does not exist|not found/.test(msg)) return 'missing_local';
  if (/eacces|permission|security|revoked|uri|open/.test(msg)) return 'permission';
  return 'permission';
}

function classifyUploadErrorCode(err, statusCode) {
  if (statusCode === 413) return 'too_large';
  if (statusCode === 401 || statusCode === 403) return 'auth';
  if (typeof statusCode === 'number' && statusCode >= 500 && statusCode <= 599) return 'server';
  const msg = String(err?.message || '').toLowerCase();
  if (/too large|exceeds.*limit|entity too large|payload too large/.test(msg)) return 'too_large';
  if (/invalid api key|removed from the desktop|unauthorized|forbidden|not accepted|device token/.test(msg)) return 'auth';
  if (/checksum|sha[-_]?256|hash mismatch|integrity/.test(msg)) return 'checksum';
  if (/enoent|no such file|does not exist|not found|file missing|was deleted/.test(msg)) return 'missing_local';
  if (/eacces|permission|security|revoked|uri.*grant|read access|cannot open/.test(msg)) return 'permission';
  if (/timeout|timed out|network|fetch failed|econn|enotfound|offline|abort|socket|unreachable|connection reset|cannot connect|no server ip/.test(msg)) return 'network';
  if (/invalid json|server rejected|internal server error|bad gateway|service unavailable|server error/.test(msg)) return 'server';
  return undefined;
}

/**
 * Best-effort check for newly shared posts targeting this device; fires a
 * local notification per post and marks it seen. Never throws — this rides
 * along on the periodic status check and must not disrupt it on failure.
 */
export async function checkAndNotifyNewShares() {
  try {
    const prefs = await getNotificationPrefs();
    if (prefs?.newShares === false) return;
    const [{ posts }, myDeviceId] = await Promise.all([
      getPendingShareNotifications(),
      getDeviceId().catch(() => ''),
    ]);
    if (!Array.isArray(posts) || posts.length === 0) return;
    const incoming = posts.filter((p) => !myDeviceId || p?.shared_by_device_id !== myDeviceId);
    for (const post of incoming) {
      await showNewSharePostNotification(post);
      // Mirror into Activity Inbox before marking seen on the server so cold-start
      // shares are never lost from the inbox bell.
      try {
        DeviceEventEmitter.emit('server-share-notified', post);
      } catch {}
    }
    await markShareNotificationsSeen(posts.map((p) => p.group_id));
  } catch {
    // Notifications are supplementary — silently ignore failures
  }
}

export async function checkDeviceConnection(options = {}) {
  let retrying = false;
  return withAutoFailover(async () => {
    const { serverIp, apiKey, serverPort, deviceId } = await getServerConfig();
    const params = new URLSearchParams({ device_id: deviceId });
    // On retry (after mesh failover), do not reuse the original AbortSignal since it may
    // already be aborted (e.g. a 6-second UI timeout fired while resolveReachableServer ran).
    const signal = retrying ? undefined : options.signal;
    retrying = true;
    const hostTarget = formatHostForUrl(serverIp);
    const res = await fetch(`http://${hostTarget}:${serverPort}/status?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    });

    if (res.status === 401) throw new Error('Invalid API key');
    if (!res.ok) throw new Error(`Server status failed (${res.status})`);

    const body = await readJsonResponse(res, 'Server status failed');
    if (body.device_connected === true) {
      checkAndNotifyNewShares();
    }
    if (body.username) {
      getUsername().then((localUser) => {
        if (!localUser && body.username) {
          setUsername(body.username).catch(() => {});
        }
      }).catch(() => {});
    }
    if (Array.isArray(body.all_ips) && body.all_ips.length > 0) {
      const connectionMode = await getConnectionMode();
      const isPrivate = connectionMode === 'private-network' || isPrivateNetworkAddress(serverIp);
      const unifiedCandidates = [
        serverIp,
        ...(Array.isArray(body.tailscale?.ips) ? body.tailscale.ips : []),
        body.tailscale?.dns_name || '',
        ...(Array.isArray(body.all_ips) ? body.all_ips : []),
      ].filter(Boolean);
      saveServerProfile({
        ip: serverIp,
        port: serverPort,
        serverId: body.server_id || '',
        all_ips: body.all_ips,
        candidateIps: unifiedCandidates,
        tailscale: body.tailscale || null,
        hostname: body.hostname || '',
        connectionMode: isPrivate ? 'private-network' : 'lan',
      }).catch(() => {});
    }
    return {
      connected: body.device_connected === true,
      serverVersion: body.server_version || '',
    };
  });
}

export async function checkServerFiles(files, options = {}) {
  return withAutoFailover(async () => {
    const { serverIp, apiKey, serverPort, deviceId } = await getServerConfig();
    const hostTarget = formatHostForUrl(serverIp);
    const url = `http://${hostTarget}:${serverPort}/files/check`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        device_id: deviceId,
        verify_disk: options.verifyDisk === true,
        files: files.map((file) => ({
          relative_path: file.relativePath,
          modified_time: file.modifiedTime,
          size: file.size || 0,
          external_id: file.id,
        })),
      }),
    });

    if (res.status === 401) throw new Error('Invalid API key');
    if (res.status === 403) throw removedDeviceError();
    if (!res.ok) throw new Error(`Server check failed (${res.status})`);

    const body = await readJsonResponse(res, 'Server check failed');
    if (!Array.isArray(body.files)) {
      throw new Error('Server check failed: invalid file list response');
    }
    return {
      files: body.files,
      deviceTotalFiles: body.device_total_files || 0,
      deviceTotalSize: body.device_total_size || 0,
    };
  });
}

/**
 * Download the server's upload index for this device.
 * Used after reinstall to rebuild the local upload cache without re-uploading files.
 */
let uploadCachePromise = null;

function createFetchTimeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

export async function fetchServerUploadCache() {
  if (!uploadCachePromise) {
    uploadCachePromise = withAutoFailover(async () => {
      const { serverIp, apiKey, serverPort, deviceId } = await getServerConfig();
      const hostTarget = formatHostForUrl(serverIp);
      const params = new URLSearchParams({ device_id: deviceId });
      const res = await fetch(`http://${hostTarget}:${serverPort}/sync/upload-cache?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: createFetchTimeoutSignal(120000),
      });

      if (res.status === 401) throw new Error('Invalid API key');
      if (res.status === 403) throw removedDeviceError();
      if (!res.ok) throw new Error(`Server upload cache failed (${res.status})`);

      const body = await readJsonResponse(res, 'Server upload cache failed');
      const files = Array.isArray(body.files) ? body.files : [];
      return {
        files,
        count: body.count ?? files.length,
        totalSize: body.total_size || 0,
      };
    }).finally(() => {
      uploadCachePromise = null;
    });
  }
  return uploadCachePromise;
}

/** Best-effort prefetch after reinstall connect; rebuilds local cache so the first sync is fast. */
export function prefetchServerUploadCache() {
  return fetchServerUploadCache()
    .then((cache) => applyServerUploadCacheRecovery(cache))
    .catch(() => undefined);
}

/**
 * Uploads a single file to the backup server.
 *
 * @param {{ uri: string, relativePath: string, modifiedTime: number, size: number, name: string }} item
 * @param {((bytes: number) => void) | null} [onProgress]
 * @returns {Promise<{ success: boolean, status?: string, deviceTotalFiles?: number, deviceTotalSize?: number, statusCode?: number, error?: string }>}
 */
export async function uploadFile(item, onProgress, options = {}) {
  const name = item.name || item.relativePath.split('/').pop() || '';
  const includeHidden = typeof options.includeHidden === 'boolean'
    ? options.includeHidden
    : await getSyncHiddenFiles();
  if (
    !isUploadableName(name, includeHidden) ||
    (!includeHidden && (isHiddenName(name) || hasHiddenPathSegment(item.relativePath, { ignoreRoot: true })))
  ) {
    // Hidden system folders/files (e.g. .thumbnails, .nomedia, .sys_install_s_time.cfg)
    // or extension-less entries are silently skipped unless the user enables hidden sync.
    return { success: true, status: 'skipped', deviceTotalFiles: 0, deviceTotalSize: 0 };
  }

  const verifyDisk = options.verifyDisk === true ? 'true' : 'false';
  const safeName = (item.name || item.relativePath.split('/').pop() || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  const uniqueId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const cacheUri = `${FileSystem.cacheDirectory}upload_tmp_${uniqueId}_${safeName}`;

  // ── Step 1: Copy SAF file to a local cache path ───────────────────────────
  // Some SAF URIs (system files, recently-deleted files, restricted paths) can
  // not be read. Treat those as graceful skips rather than hard failures.
  try {
    if (item.uri && item.uri.startsWith('content://')) {
      await FileSystem.StorageAccessFramework.copyAsync({ from: item.uri, to: cacheUri });
    } else {
      await FileSystem.copyAsync({ from: item.uri, to: cacheUri });
    }
  } catch (copyErr) {
    try {
      await FileSystem.copyAsync({ from: item.uri, to: cacheUri });
    } catch {
      // Log the raw technical detail to the Expo console / dev tools only.
      console.warn(
        '[Uploader] Could not read file for upload (skipped):',
        item.relativePath,
        copyErr?.message
      );
      // Translate to a user-friendly error and re-throw so the worker counts it.
      const err = new Error(toUserFriendlyError(copyErr));
      err.errorCode = classifyCopyErrorCode(copyErr);
      throw err;
    }
  }

  // ── Step 2: Upload via HTTP (with mesh auto-failover) ───────────────────────
  try {
    const cachedInfo = await FileSystem.getInfoAsync(cacheUri, { size: true });
    const uploadSize = Number.isFinite(cachedInfo?.size) && cachedInfo.size >= 0 ? cachedInfo.size : (item.size || 0);
    const doUpload = async () => {
      const { serverIp, apiKey, serverPort, deviceId } = await getServerConfig();
      const hostTarget = formatHostForUrl(serverIp);
      const params = new URLSearchParams({
        relative_path: item.relativePath,
        modified_time: String(item.modifiedTime),
        size: String(uploadSize),
        external_id: item.id || '',
        sha256: item.sha256 || '',
        device_id: deviceId,
        verify_disk: verifyDisk,
      });
      const rawUrl = `http://${hostTarget}:${serverPort}/upload/raw?${params.toString()}`;
      const multipartUrl = `http://${hostTarget}:${serverPort}/upload`;

      const uploadRaw = () => FileSystem.uploadAsync(rawUrl, cacheUri, {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        mimeType: 'application/octet-stream',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/octet-stream',
        },
      });

      const uploadMultipart = () => FileSystem.uploadAsync(multipartUrl, cacheUri, {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: 'file',
        mimeType: 'application/octet-stream',
        parameters: {
          relative_path: item.relativePath,
          modified_time: String(item.modifiedTime),
          size: String(uploadSize),
          external_id: item.id || '',
          sha256: item.sha256 || '',
          device_id: deviceId,
          verify_disk: verifyDisk,
        },
        headers: { Authorization: `Bearer ${apiKey}` },
      });

      if (FileSystem.FileSystemUploadType.BINARY_CONTENT) {
        let response = await uploadRaw();
        if ([404, 405, 414, 422].includes(response.status)) {
          response = await uploadMultipart();
        }
        return response;
      }
      return await uploadMultipart();
    };

    let res;
    try {
      if (uploadSize >= RESUMABLE_UPLOAD_THRESHOLD_BYTES) {
        const body = await uploadResumableFile(cacheUri, item, uploadSize, onProgress);
        res = { status: 200, body: JSON.stringify(body) };
      } else {
        res = await withAutoFailover(doUpload);
      }
    } catch (uploadErr) {
      // Raw native rejection from ExponentFileSystem — sanitize before propagating.
      console.warn(
        '[Uploader] uploadAsync native error (sanitized for UI):',
        item.relativePath,
        uploadErr?.message
      );
      const err = new Error(toUserFriendlyError(uploadErr));
      const status = typeof uploadErr?.statusCode === 'number'
        ? uploadErr.statusCode
        : typeof uploadErr?.status === 'number'
          ? uploadErr.status
          : null;
      if (status !== null) err.statusCode = status;
      const derivedCode = uploadErr?.errorCode || classifyUploadErrorCode(uploadErr, status);
      if (derivedCode) err.errorCode = derivedCode;
      throw err;
    }

    onProgress && onProgress(uploadSize);

    // Any 200 response means the server accepted the file successfully
    if (res.status === 200) {
      const body = parseUploadBody(res.body);
      return {
        success: true,
        status: body.status || 'uploaded',
        deviceTotalFiles: body.device_total_files || 0,
        deviceTotalSize: body.device_total_size || 0,
      };
    }

    // 401 = wrong API key — throw so the caller can surface this prominently
    if (res.status === 401) {
      const err = new Error('Invalid API key');
      err.statusCode = 401;
      err.errorCode = 'auth';
      throw err;
    }
    if (res.status === 403) throw removedDeviceError();

    let serverDetail = '';
    try {
      const parsed = parseUploadBody(res.body);
      serverDetail = parsed?.detail || parsed?.error || '';
    } catch {}
    return {
      success: false,
      statusCode: res.status,
      error: serverDetail || `Server rejected the file (${res.status})`,
    };
  } finally {
    // Always clean up the cache file, even on failure
    await FileSystem.deleteAsync(cacheUri, { idempotent: true }).catch(() => {});
  }
}

/**
 * Post a completed sync session summary to the server so the desktop History
 * page shows per-device audit records without relying solely on the phone.
 * This is best-effort: a network failure here must never break the sync flow.
 *
 * @param {object} session  — fields matching SyncSessionRequest on the server
 */
export async function postSyncSession(session) {
  try {
    const { serverIp, apiKey, serverPort, deviceId } = await getServerConfig();
    const hostTarget = formatHostForUrl(serverIp);
    await fetch(`http://${hostTarget}:${serverPort}/sync/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ ...session, device_id: session.device_id ?? deviceId }),
    });
  } catch {
    // Intentionally silenced — server history is supplementary; local history is primary
  }
}
