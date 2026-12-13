'use strict';

import { FinetuneHistory } from './finetune-history.js';
import {
  createBackupPayload,
  buildBackupFilename,
  downloadBackupJson,
  parseAndValidateBackupJson,
} from './calibration-backup.js';
import { formatLocalizedDate, la } from './utils.js';
import { l } from './translations.js';

let activeController = null;
let tabCallbacks = {
  onApplied: null,
  onBackupDownloaded: null,
  onError: null,
};
let validatedBackup = null;
let initialized = false;

/**
 * Inicializa os listeners da aba Backup / Restore uma única vez na inicialização do app.
 * @param {Object} callbacks - Callbacks de integração com a UI principal
 * @param {Function|null} callbacks.onApplied - Chamado após restaurar/aplicar valores em memória
 * @param {Function|null} callbacks.onBackupDownloaded - Chamado após download do backup original
 * @param {Function|null} callbacks.onError - Chamado quando ocorrer erro de operação
 */
export function init_backup_tab(callbacks = {}) {
  tabCallbacks = {
    onApplied: callbacks.onApplied || null,
    onBackupDownloaded: callbacks.onBackupDownloaded || null,
    onError: callbacks.onError || null,
  };

  if (initialized) {
    return;
  }
  initialized = true;

  $('#backup-tab').on('shown.bs.tab', () => {
    refresh_backup_tab();
  });

  document.getElementById('backupTabDownloadOriginalBtn')?.addEventListener('click', () => {
    handleDownloadOriginal().catch(notifyError);
  });
  document.getElementById('backupTabDownloadCurrentBtn')?.addEventListener('click', () => {
    handleDownloadCurrent().catch(notifyError);
  });
  document.getElementById('restore-session-btn')?.addEventListener('click', () => {
    handleRestoreSession().catch(notifyError);
  });
  document.getElementById('backupTabRiskAckCheckbox')?.addEventListener('change', () => {
    syncRestoreControls();
  });
  document.getElementById('backupTabSelectFileBtn')?.addEventListener('click', () => {
    const input = document.getElementById('backupTabFileInput');
    if (input) {
      input.value = '';
      input.click();
    }
  });
  document.getElementById('backupTabFileInput')?.addEventListener('change', (event) => {
    handleFileSelected(event).catch(err => showFileError(err?.message || String(err)));
  });
  document.getElementById('backupTabApplyBtn')?.addEventListener('click', () => {
    handleApplyBackup().catch(notifyError);
  });
}

/**
 * Exibe a aba Backup / Restore para controles compatíveis (DualSense e DualSense Edge).
 * @param {Object} controllerManager - Instância ativa do ControllerManager
 */
export function show_backup_tab(controllerManager) {
  activeController = controllerManager || null;
  resetRestoreSection();
  refresh_backup_tab();
  $('#backup-tab').show();
}

/**
 * Atualiza os cards da aba Backup / Restore com os dados atuais da sessão e do backup original.
 */
export function refresh_backup_tab() {
  if (!activeController?.isConnected?.()) {
    return;
  }
  renderBackupSection();
  renderSessionRestoreSection();
  syncRestoreControls();
}

/**
 * Oculta a aba Backup / Restore ao desconectar ou para modelos sem suporte numérico.
 */
export function hide_backup_tab() {
  activeController = null;
  if ($('#backup-tab').hasClass('active')) {
    $('#controller-tab').tab('show');
  }
  $('#backup-tab').hide();
  resetRestoreSection();
  renderSessionRestoreSection();
}

function getControllerContext() {
  const metadata = activeController?.getControllerMetadata?.() || {};
  const model = metadata.model || activeController?.getModel?.() || 'DS5';
  const maxValue = metadata.maxValue || activeController?.getFinetuneMaxValue?.() || 65535;
  return {
    model,
    maxValue,
    serialNumber: metadata.serialNumber || null,
    color: metadata.color || null,
    boardModel: metadata.boardModel || null,
    fwVersion: metadata.fwVersion || null,
  };
}

function notifyError(error) {
  const message = error?.message || String(error);
  if (typeof tabCallbacks.onError === 'function') {
    tabCallbacks.onError(message);
  } else {
    console.error(message);
  }
}

function renderBackupSection() {
  const ctx = getControllerContext();
  const original = ctx.serialNumber ? FinetuneHistory.getOriginalBackup(ctx.serialNumber) : null;
  const badgeEl = document.getElementById('backupTabOriginalBadge');
  const metaEl = document.getElementById('backupTabOriginalMeta');
  const downloadOrigBtn = document.getElementById('backupTabDownloadOriginalBtn');
  const downloadCurrBtn = document.getElementById('backupTabDownloadCurrentBtn');

  if (badgeEl) {
    if (!original) {
      badgeEl.className = 'badge bg-secondary';
      badgeEl.textContent = l('Not captured yet');
    } else if (original.downloaded) {
      badgeEl.className = 'badge bg-success';
      badgeEl.textContent = l('Original backup downloaded');
    } else {
      badgeEl.className = 'badge bg-warning text-dark';
      badgeEl.textContent = l('Original backup pending download');
    }
  }

  if (metaEl) {
    if (original) {
      const parts = [
        `${l('Captured at')}: ${formatLocalizedDate(original.timestamp)}`,
        ctx.serialNumber ? `${l('Serial Number')}: ${ctx.serialNumber}` : null,
        (original.color || ctx.color) ? `${l('Color')}: ${original.color || ctx.color}` : null,
      ].filter(Boolean);
      metaEl.textContent = parts.join(' • ');
    } else {
      metaEl.textContent = l('No pinned original backup found yet for this controller. Downloading will capture the initial state.');
    }
  }

  const isConnected = Boolean(activeController?.isConnected?.());
  if (downloadOrigBtn) downloadOrigBtn.disabled = !isConnected;
  if (downloadCurrBtn) downloadCurrBtn.disabled = !isConnected;
}

function renderSessionRestoreSection() {
  const metaEl = document.getElementById('backupTabSessionMeta');
  const valuesEl = document.getElementById('backupTabSessionValues');
  const sessionBtn = document.getElementById('restore-session-btn');

  const sessionPoint = activeController?.getSessionRestorePoint?.() || null;
  if (!sessionPoint || !Array.isArray(sessionPoint.data)) {
    if (metaEl) metaEl.textContent = l('No session restore point captured yet.');
    if (valuesEl) valuesEl.textContent = '';
    if (sessionBtn) sessionBtn.disabled = true;
    return;
  }

  if (metaEl) {
    metaEl.textContent = `${l('Captured at')}: ${formatLocalizedDate(sessionPoint.timestamp)}`;
  }
  if (valuesEl) {
    valuesEl.textContent = `${l('Values')}: ${sessionPoint.data.join(', ')}`;
  }

  // Sincroniza também o estado de habilitação do botão de sessão
  if (sessionBtn && activeController) {
    const canRestore = activeController.hasSessionRestorePoint()
      && (Boolean(activeController.has_changes_to_write) || activeController.sessionFlashedOnce);
    sessionBtn.disabled = !canRestore;
    sessionBtn.classList.toggle('btn-outline-warning', canRestore);
    sessionBtn.classList.toggle('btn-outline-secondary', !canRestore);
  }
}

function resetRestoreSection() {
  validatedBackup = null;

  const riskCheckbox = document.getElementById('backupTabRiskAckCheckbox');
  if (riskCheckbox) riskCheckbox.checked = false;

  const fileInput = document.getElementById('backupTabFileInput');
  if (fileInput) fileInput.value = '';

  clearFileError();
  hidePreview();
  syncRestoreControls();
}

function syncRestoreControls() {
  const riskChecked = Boolean(document.getElementById('backupTabRiskAckCheckbox')?.checked);
  const isConnected = Boolean(activeController?.isConnected?.());

  const selectBtn = document.getElementById('backupTabSelectFileBtn');
  if (selectBtn) {
    selectBtn.disabled = !(riskChecked && isConnected);
  }

  const applyBtn = document.getElementById('backupTabApplyBtn');
  if (applyBtn) {
    applyBtn.disabled = !(riskChecked && isConnected && Boolean(validatedBackup));
  }
}

function clearFileError() {
  const errEl = document.getElementById('backupTabFileError');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('d-none');
  }
}

function showFileError(message) {
  validatedBackup = null;
  hidePreview();
  const errEl = document.getElementById('backupTabFileError');
  if (errEl) {
    errEl.textContent = message;
    errEl.classList.remove('d-none');
  }
  syncRestoreControls();
}

function hidePreview() {
  const previewEl = document.getElementById('backupTabFilePreview');
  if (previewEl) {
    previewEl.classList.add('d-none');
  }
  document.getElementById('backupTabPreviewMeta')?.replaceChildren();
  document.getElementById('backupTabPreviewValues')?.replaceChildren();
  const serialWarnEl = document.getElementById('backupTabSerialWarning');
  if (serialWarnEl) {
    serialWarnEl.textContent = '';
    serialWarnEl.classList.add('d-none');
  }
}

async function handleDownloadOriginal() {
  if (!activeController?.isConnected?.()) {
    throw new Error(l('No controller connected'));
  }

  const ctx = getControllerContext();
  const original = ctx.serialNumber ? FinetuneHistory.getOriginalBackup(ctx.serialNumber) : null;
  let values = original?.data;
  let capturedAt = original?.timestamp || Date.now();

  if (!Array.isArray(values) || values.length !== 12) {
    const sessionPoint = activeController.getSessionRestorePoint?.();
    values = sessionPoint?.data || await activeController.getInMemoryModuleData();
    capturedAt = sessionPoint?.timestamp || Date.now();
  }

  if (!Array.isArray(values) || values.length !== 12) {
    throw new Error(l('Could not read calibration data from controller.'));
  }

  const color = original?.color || ctx.color || null;
  const model = original?.model || ctx.model;
  const maxValue = original?.maxValue || ctx.maxValue;

  const payload = createBackupPayload({
    values,
    serialNumber: ctx.serialNumber,
    model,
    maxValue,
    color,
    boardModel: original?.boardModel ?? ctx.boardModel,
    fwVersion: original?.fwVersion ?? ctx.fwVersion,
    capturedAt,
    kind: 'original',
  });

  const filename = buildBackupFilename({
    model,
    serialNumber: ctx.serialNumber,
    color,
    timestamp: capturedAt,
    kind: 'original',
  });

  downloadBackupJson(payload, filename);

  if (ctx.serialNumber) {
    if (!original) {
      FinetuneHistory.ensureOriginalBackup(values, ctx.serialNumber, { ...ctx, model, maxValue, color });
    }
    FinetuneHistory.markOriginalDownloaded(ctx.serialNumber);
    tabCallbacks.onBackupDownloaded?.(ctx.serialNumber);
    renderBackupSection();
  }

  la('original_backup_downloaded', { model, source: 'backup_tab' });
}

async function handleDownloadCurrent() {
  if (!activeController?.isConnected?.()) {
    throw new Error(l('No controller connected'));
  }

  const values = await activeController.getInMemoryModuleData();
  if (!Array.isArray(values) || values.length !== 12) {
    throw new Error(l('Could not read current calibration values to export.'));
  }

  const ctx = getControllerContext();
  const now = Date.now();
  const payload = createBackupPayload({
    values,
    serialNumber: ctx.serialNumber,
    model: ctx.model,
    maxValue: ctx.maxValue,
    color: ctx.color,
    boardModel: ctx.boardModel,
    fwVersion: ctx.fwVersion,
    capturedAt: now,
    kind: 'current',
  });

  const filename = buildBackupFilename({
    model: ctx.model,
    serialNumber: ctx.serialNumber,
    color: ctx.color,
    timestamp: now,
    kind: 'current',
  });

  downloadBackupJson(payload, filename);
  la('calibration_backup_exported', { kind: 'current', model: ctx.model, source: 'backup_tab' });
}

async function handleRestoreSession() {
  if (!activeController?.isConnected?.() || !activeController.hasSessionRestorePoint()) {
    return;
  }

  const result = await activeController.restoreSessionPoint();
  refresh_backup_tab();
  $('#controller-tab').tab('show');

  const message = result.requiresFlash
    ? l('Session initial state restored in controller memory! Click "Save changes permanently" to write it back to the controller.')
    : l('Session initial state restored in controller memory.');
  tabCallbacks.onApplied?.(message);
  la('session_restore_point_clicked', { source: 'backup_tab' });
}

async function handleFileSelected(event) {
  const input = event.target;
  const file = input?.files?.[0];
  if (!file) return;

  clearFileError();
  const ctx = getControllerContext();
  const rawText = await file.text();
  const validation = parseAndValidateBackupJson(rawText, {
    expectedModel: ctx.model,
    expectedMaxValue: ctx.maxValue,
    expectedSerial: ctx.serialNumber,
  });

  if (!validation.ok) {
    const messageMap = {
      EMPTY_FILE: l('The selected backup file is empty.'),
      FILE_TOO_LARGE: l('The selected file exceeds the maximum allowed backup size.'),
      INVALID_JSON: l('The selected file is not valid JSON.'),
      INVALID_SCHEMA: l('Invalid backup file structure.'),
      UNSUPPORTED_VERSION: l('Unsupported backup schema version.'),
      MODEL_MISMATCH: l('This backup file is for a different controller model and cannot be applied.'),
      SERIAL_MISMATCH: l('This backup file belongs to a different controller serial number and cannot be applied.'),
      INVALID_VALUES: l('Backup calibration values are invalid or out of range for this controller.'),
      CHECKSUM_MISMATCH: l('Backup integrity check failed. The file may be corrupted or modified.'),
    };
    showFileError(messageMap[validation.errorCode] || validation.message);
    return;
  }

  validatedBackup = validation;
  renderPreview(file.name, validation, ctx);
  syncRestoreControls();
}

function renderPreview(filename, validation, ctx) {
  const previewEl = document.getElementById('backupTabFilePreview');
  const filenameEl = document.getElementById('backupTabPreviewFilename');
  const serialWarnEl = document.getElementById('backupTabSerialWarning');
  const metaEl = document.getElementById('backupTabPreviewMeta');
  const valuesEl = document.getElementById('backupTabPreviewValues');

  if (!previewEl || !metaEl || !valuesEl) return;

  if (filenameEl) {
    filenameEl.textContent = filename;
  }

  if (serialWarnEl) {
    if (validation.warnings.serialMismatch) {
      serialWarnEl.textContent = `${l('This backup belongs to a different controller serial number')} (${validation.warnings.backupSerial} ≠ ${ctx.serialNumber}).`;
      serialWarnEl.classList.remove('d-none');
    } else {
      serialWarnEl.textContent = '';
      serialWarnEl.classList.add('d-none');
    }
  }

  metaEl.replaceChildren();
  const controllerMeta = validation.payload.controller || {};
  const rows = [
    [l('Model'), controllerMeta.model || '-'],
    [l('Serial Number'), controllerMeta.serialNumber || l('Unknown')],
    [l('Color'), controllerMeta.color || l('Unknown')],
    [l('Board Model'), controllerMeta.boardModel || l('Unknown')],
    [l('Captured at'), validation.payload.capturedAt ? formatLocalizedDate(validation.payload.capturedAt) : '-'],
  ];

  rows.forEach(([label, value]) => {
    const dt = document.createElement('dt');
    dt.className = 'col-sm-4 text-muted mb-1';
    dt.textContent = label;

    const dd = document.createElement('dd');
    dd.className = 'col-sm-8 mb-1';
    dd.textContent = String(value);

    metaEl.appendChild(dt);
    metaEl.appendChild(dd);
  });

  valuesEl.textContent = `${l('Values')}: ${validation.values.join(', ')}`;
  previewEl.classList.remove('d-none');
}

async function handleApplyBackup() {
  const riskChecked = Boolean(document.getElementById('backupTabRiskAckCheckbox')?.checked);
  if (!riskChecked) {
    throw new Error(l('Please confirm that you understand the risks before applying a backup file.'));
  }
  if (!validatedBackup || !activeController?.isConnected?.()) {
    throw new Error(l('No validated backup file selected.'));
  }

  const ctx = getControllerContext();
  await activeController.writeFinetuneData(validatedBackup.values);
  activeController.setHasChangesToWrite(true);

  resetRestoreSection();
  refresh_backup_tab();
  $('#controller-tab').tab('show');

  tabCallbacks.onApplied?.(
    l('Backup imported and applied to controller memory! Test the sticks and click "Save changes permanently" to write it to the controller.')
  );
  la('calibration_backup_imported', {
    model: ctx.model,
    source: 'backup_tab',
  });
}
