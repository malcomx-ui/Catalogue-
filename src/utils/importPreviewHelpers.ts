/**
 * Shared non-blocking Excel import preview helpers (main-thread yield,
 * progress state, and pre-import summary tab types) for FTB, OPB, and
 * general mortgage import modals.
 */

export type ImportPreviewTab = 'all' | 'new' | 'updates' | 'skipped' | 'blank_prn';

export interface ImportScanProgress {
  active: boolean;
  percent: number;
  stage: string;
  detail: string;
}

export const IDLE_IMPORT_SCAN_PROGRESS: ImportScanProgress = {
  active: false,
  percent: 0,
  stage: '',
  detail: '',
};

/**
 * Yields control back to the browser event loop so React can paint progress
 * updates and keep the modal responsive while scanning/diffing large files.
 */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
