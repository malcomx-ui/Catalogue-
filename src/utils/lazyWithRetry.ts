import React, { ComponentType, LazyExoticComponent } from 'react';

const CHUNK_RELOAD_STORAGE_KEY = 'mk_chunk_reload_guard_ts';
const CHUNK_RELOAD_COOLDOWN_MS = 15000;
const DYNAMIC_IMPORT_RETRY_DELAY_MS = 350;

const DYNAMIC_IMPORT_ERROR_PATTERNS = [
  'failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'importing a module script failed',
  'loading chunk',
  'loading css chunk',
  'chunkloaderror',
  'unable to preload css',
  'failed to load module script',
  'dynamically imported module',
];

export function isDynamicImportError(error: unknown): boolean {
  if (!error) return false;
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name || '')
      : '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : String(error);

  const combined = `${name} ${message}`.toLowerCase();
  return DYNAMIC_IMPORT_ERROR_PATTERNS.some((pattern) => combined.includes(pattern));
}

function getLastReloadTimestamp(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const parsed = Number(raw || 0);
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

export function clearChunkReloadGuard(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
  } catch {
    // ignore storage restrictions
  }
}

/**
 * Triggers a clean page reload at most once per cooldown window to pick up fresh
 * deployment chunk hashes without risking an infinite reload loop.
 * Returns true if a reload was initiated, false if suppressed by cooldown.
 */
export function triggerChunkReload(source?: string): boolean {
  if (typeof window === 'undefined') return false;
  const now = Date.now();
  const lastReloadAt = getLastReloadTimestamp();
  if (lastReloadAt > 0 && now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
    return false;
  }
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // ignore storage restrictions
  }
  console.warn(
    `[lazyWithRetry] Reloading application to recover stale module chunk${source ? ` (${source})` : ''}.`
  );
  window.location.reload();
  return true;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resilient React.lazy wrapper:
 * - Attempts the dynamic import normally.
 * - On chunk/module fetch error, retries once after a short delay.
 * - If the retry still fails due to a stale/missing chunk, triggers a loop-safe clean
 *   page reload so the browser loads the updated deployment manifest and chunks.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  moduleName?: string
): LazyExoticComponent<T> {
  return React.lazy(async () => {
    try {
      const mod = await importer();
      clearChunkReloadGuard();
      return mod;
    } catch (firstError) {
      if (!isDynamicImportError(firstError)) {
        throw firstError;
      }

      console.warn(
        `[lazyWithRetry] Initial chunk load failed${moduleName ? ` for ${moduleName}` : ''}; retrying once...`,
        firstError
      );

      await delay(DYNAMIC_IMPORT_RETRY_DELAY_MS);

      try {
        const retryMod = await importer();
        clearChunkReloadGuard();
        return retryMod;
      } catch (retryError) {
        if (isDynamicImportError(retryError)) {
          const reloaded = triggerChunkReload(moduleName);
          if (reloaded) {
            // Keep Suspense fallback visible while the browser completes the clean reload.
            return await new Promise<{ default: T }>(() => {});
          }
        }
        throw retryError;
      }
    }
  });
}

let chunkErrorHandlersInstalled = false;

/**
 * Installs Vite's `vite:preloadError` listener so preload/CSS/chunk hash mismatches
 * after a new deployment recover cleanly with the same loop-safe reload guard.
 */
export function installChunkErrorHandlers(): void {
  if (chunkErrorHandlersInstalled || typeof window === 'undefined') return;
  chunkErrorHandlersInstalled = true;

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    triggerChunkReload('vite:preloadError');
  });
}
