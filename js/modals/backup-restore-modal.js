'use strict';

import { FinetuneHistory } from '../finetune-history.js';
import {
  createBackupPayload,
  buildBackupFilename,
  downloadBackupJson,
  parseAndValidateBackupJson,
} from '../calibration-backup.js';
import { formatLocalizedDate, la } from '../utils.js';
import { l } from '../translations.js';

/**
 * Modal dedicado de Backup e Restauração por Arquivo (.json) com termo de responsabilidade
 * e pré-visualização antes da aplicação na memória RAM do controle.
 */
export class BackupRestoreModal {
  constructor(controllerInstance = null, doneCallback = null) {
    this.controller = controllerInstance;
    this.doneCallback = doneCallback;
    this.modalElement = document.getElementById('backupRestoreModal');
    this.bootstrapModal = this.modalElement ? bootstrap.Modal.getOrCreateInstance(this.modalElement) : null;

    this.initialFocus = 'backup';
    this.metadata = null;
    this.onBackupDownloaded = null;
    this.validatedBackup = null;
    this.selectedFilename = '';

    this._boundModalHidden = () => destroyCurrentInstance();
    this._boundModalShown = () => this._handleModalShown();
    this._boundDownloadOriginal = () => {
      this._downloadOriginalBackup().catch(err => this._notifyError(err));
    };
    this._boundDownloadCurrent = () => {
      this._downloadCurrentBackup().catch(err => this._notifyError(err));
    };
    this._boundRiskToggle = () => this._syncRestoreControls();
    this._boundSelectFileClick = () => {
      const input = document.getElementById('backupModalFileInput');
      if (input) {
        input.value = '';
        input.click();
      }
    };
    this._boundFileChange = (event) => {
      this._handleFileSelected(event).catch(err => this._showFileError(err?.message || String(err)));
    };
    this._boundApplyClick = () => {
      this._applySelectedBackup().catch(err => this._notifyError(err));
    };

    this._initEventListeners();
  }

  _initEventListeners() {
    if (this.modalElement) {
      this.modalElement.addEventListener('hidden.bs.modal', this._boundModalHidden);
      this.modalElement.addEventListener('shown.bs.modal', this._boundModalShown);
    }
    document.getElementById('backupModalDownloadOriginalBtn')?.addEventListener('click', this._boundDownloadOriginal);
    document.getElementById('backupModalDownloadCurrentBtn')?.addEventListener('click', this._boundDownloadCurrent);
    document.getElementById('restoreRiskAckCheckbox')?.addEventListener('change', this._boundRiskToggle);
    document.getElementById('backupModalSelectFileBtn')?.addEventListener('click', this._boundSelectFileClick);
    document.getElementById('backupModalFileInput')?.addEventListener('change', this._boundFileChange);
    document.getElementById('backupModalApplyBtn')?.addEventListener('click', this._boundApplyClick);
  }

  removeEventListeners() {
    if (this.modalElement) {
      this.modalElement.removeEventListener('hidden.bs.modal', this._boundModalHidden);
      this.modalElement.removeEventListener('shown.bs.modal', this._boundModalShown);
    }
    document.getElementById('backupModalDownloadOriginalBtn')?.removeEventListener('click', this._boundDownloadOriginal);
    document.getElementById('backupModalDownloadCurrentBtn')?.removeEventListener('click', this._boundDownloadCurrent);
    document.getElementById('restoreRiskAckCheckbox')?.removeEventListener('change', this._boundRiskToggle);
    document.getElementById('backupModalSelectFileBtn')?.removeEventListener('click', this._boundSelectFileClick);
    document.getElementById('backupModalFileInput')?.removeEventListener('change', this._boundFileChange);
    document.getElementById('backupModalApplyBtn')?.removeEventListener('click', this._boundApplyClick);
  }

  /**
   * Abre o modal preparando o status do backup original e resetando a área de restauração.
   * @param {Object} options - Opções de abertura ({ initialFocus, metadata, onBackupDownloaded })
   */
  async open(options = {}) {
    if (!this.bootstrapModal) {
      throw new Error('Backup & Restore modal element not found');
    }

    this.initialFocus = options.initialFocus === 'restore' ? 'restore' : 'backup';
    this.metadata = options.metadata || null;
    this.onBackupDownloaded = options.onBackupDownloaded || null;

    this._resetRestoreSection();
    this._renderBackupSection();
    this._applySectionHighlight();
    this.bootstrapModal.show();
  }

  close() {
    this.bootstrapModal?.hide();
  }

  /**
   * Obtém contexto de identificação do controle conectado.
   * @private
   */
  _getControllerContext() {
    const model = this.metadata?.model || this.controller?.getModel?.() || 'DS5';
    const maxValue = this.metadata?.maxValue || this.controller?.getFinetuneMaxValue?.() || 65535;
    return {
      model,
      maxValue,
      serialNumber: this.metadata?.serialNumber || null,
      color: this.metadata?.color || null,
      boardModel: this.metadata?.boardModel || null,
      fwVersion: this.metadata?.fwVersion || null,
    };
  }

  _notifyError(error) {
    const message = error?.message || String(error);
    if (typeof this.doneCallback === 'function') {
      this.doneCallback(false, message);
    } else {
      console.error(message);
    }
  }

  _handleModalShown() {
    if (this.initialFocus === 'restore') {
      const section = document.getElementById('backupModalRestoreSection');
      section?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      document.getElementById('restoreRiskAckCheckbox')?.focus();
    } else {
      document.getElementById('backupModalDownloadOriginalBtn')?.focus();
    }
  }

  _applySectionHighlight() {
    const backupSec = document.getElementById('backupModalBackupSection');
    const restoreSec = document.getElementById('backupModalRestoreSection');
    backupSec?.classList.toggle('border-primary', this.initialFocus === 'backup');
    restoreSec?.classList.toggle('border-warning', this.initialFocus === 'restore');
  }

  /**
   * Atualiza o card de backup original fixado dentro do modal.
   * @private
   */
  _renderBackupSection() {
    const ctx = this._getControllerContext();
    const original = ctx.serialNumber ? FinetuneHistory.getOriginalBackup(ctx.serialNumber) : null;
    const badgeEl = document.getElementById('backupModalOriginalBadge');
    const metaEl = document.getElementById('backupModalOriginalMeta');
    const downloadOrigBtn = document.getElementById('backupModalDownloadOriginalBtn');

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

    if (downloadOrigBtn) {
      downloadOrigBtn.disabled = !this.controller?.isConnected?.();
    }
  }

  /**
   * Reseta termo de risco, arquivo selecionado e preview a cada abertura.
   * @private
   */
  _resetRestoreSection() {
    this.validatedBackup = null;
    this.selectedFilename = '';

    const riskCheckbox = document.getElementById('restoreRiskAckCheckbox');
    if (riskCheckbox) riskCheckbox.checked = false;

    const fileInput = document.getElementById('backupModalFileInput');
    if (fileInput) fileInput.value = '';

    this._clearFileError();
    this._hidePreview();
    this._syncRestoreControls();
  }

  _syncRestoreControls() {
    const riskChecked = Boolean(document.getElementById('restoreRiskAckCheckbox')?.checked);
    const isConnected = Boolean(this.controller?.isConnected?.());

    const selectBtn = document.getElementById('backupModalSelectFileBtn');
    if (selectBtn) {
      selectBtn.disabled = !(riskChecked && isConnected);
    }

    const applyBtn = document.getElementById('backupModalApplyBtn');
    if (applyBtn) {
      applyBtn.disabled = !(riskChecked && isConnected && Boolean(this.validatedBackup));
    }
  }

  _clearFileError() {
    const errEl = document.getElementById('backupModalFileError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }
  }

  _showFileError(message) {
    this.validatedBackup = null;
    this._hidePreview();
    const errEl = document.getElementById('backupModalFileError');
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.remove('d-none');
    }
    this._syncRestoreControls();
  }

  _hidePreview() {
    const previewEl = document.getElementById('backupModalFilePreview');
    if (previewEl) {
      previewEl.classList.add('d-none');
    }
    document.getElementById('backupModalPreviewMeta')?.replaceChildren();
    document.getElementById('backupModalPreviewValues')?.replaceChildren();
    const serialWarnEl = document.getElementById('backupModalSerialWarning');
    if (serialWarnEl) {
      serialWarnEl.textContent = '';
      serialWarnEl.classList.add('d-none');
    }
  }

  /**
   * Baixa o backup original fixado (ou o ponto inicial da sessão como fallback).
   * @private
   */
  async _downloadOriginalBackup() {
    if (!this.controller?.isConnected?.()) {
      throw new Error(l('No controller connected'));
    }

    const ctx = this._getControllerContext();
    const original = ctx.serialNumber ? FinetuneHistory.getOriginalBackup(ctx.serialNumber) : null;
    let values = original?.data;
    let capturedAt = original?.timestamp || Date.now();

    if (!Array.isArray(values) || values.length !== 12) {
      const sessionPoint = this.controller.getSessionRestorePoint?.();
      values = sessionPoint?.data || await this.controller.getInMemoryModuleData();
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
      this.onBackupDownloaded?.();
      this._renderBackupSection();
    }

    la('original_backup_downloaded', { model, source: 'backup_modal' });
  }

  /**
   * Baixa o estado atual presente na memória RAM do controle.
   * @private
   */
  async _downloadCurrentBackup() {
    if (!this.controller?.isConnected?.()) {
      throw new Error(l('No controller connected'));
    }

    const values = await this.controller.getInMemoryModuleData();
    if (!Array.isArray(values) || values.length !== 12) {
      throw new Error(l('Could not read current calibration values to export.'));
    }

    const ctx = this._getControllerContext();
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
    la('calibration_backup_exported', { kind: 'current', model: ctx.model, source: 'backup_modal' });
  }

  /**
   * Valida o arquivo JSON selecionado e exibe pré-visualização segura antes da aplicação.
   * @private
   */
  async _handleFileSelected(event) {
    const input = event.target;
    const file = input?.files?.[0];
    if (!file) return;

    this._clearFileError();
    const ctx = this._getControllerContext();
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
        INVALID_VALUES: l('Backup calibration values are invalid or out of range for this controller.'),
        CHECKSUM_MISMATCH: l('Backup integrity check failed. The file may be corrupted or modified.'),
      };
      this._showFileError(messageMap[validation.errorCode] || validation.message);
      return;
    }

    this.validatedBackup = validation;
    this.selectedFilename = file.name;
    this._renderPreview(file.name, validation, ctx);
    this._syncRestoreControls();
  }

  /**
   * Renderiza a pré-visualização do backup validado via nós DOM seguros (sem innerHTML dinâmico).
   * @private
   */
  _renderPreview(filename, validation, ctx) {
    const previewEl = document.getElementById('backupModalFilePreview');
    const filenameEl = document.getElementById('backupModalPreviewFilename');
    const serialWarnEl = document.getElementById('backupModalSerialWarning');
    const metaEl = document.getElementById('backupModalPreviewMeta');
    const valuesEl = document.getElementById('backupModalPreviewValues');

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

  /**
   * Aplica na RAM do controle os valores pré-visualizados após o aceite de risco.
   * @private
   */
  async _applySelectedBackup() {
    const riskChecked = Boolean(document.getElementById('restoreRiskAckCheckbox')?.checked);
    if (!riskChecked) {
      throw new Error(l('Please confirm that you understand the risks before applying a backup file.'));
    }
    if (!this.validatedBackup || !this.controller?.isConnected?.()) {
      throw new Error(l('No validated backup file selected.'));
    }

    const ctx = this._getControllerContext();
    if (this.validatedBackup.warnings.serialMismatch) {
      const proceed = confirm(
        `${l('This backup belongs to a different controller serial number')} (${this.validatedBackup.warnings.backupSerial} ≠ ${ctx.serialNumber}). ${l('Apply it to controller memory anyway?')}`
      );
      if (!proceed) {
        return;
      }
    }

    await this.controller.writeFinetuneData(this.validatedBackup.values);
    this.controller.setHasChangesToWrite(true);
    this.close();

    this.doneCallback?.(
      true,
      l('Backup imported and applied to controller memory! Test the sticks and click "Save changes permanently" to write it to the controller.')
    );
    la('calibration_backup_imported', {
      model: ctx.model,
      serialMismatch: this.validatedBackup.warnings.serialMismatch,
      source: 'backup_modal',
    });
  }
}

let currentBackupRestoreInstance = null;

function destroyCurrentInstance() {
  if (currentBackupRestoreInstance) {
    currentBackupRestoreInstance.removeEventListeners();
    currentBackupRestoreInstance = null;
  }
}

/**
 * Abre o modal dedicado de Backup e Restauração por Arquivo (.json).
 * @param {Object} controllerInstance - Instância do ControllerManager
 * @param {Object} options - Opções de abertura
 * @param {Function|null} doneCallback - Callback chamado após restauração ou erro
 */
export async function show_backup_restore_modal(controllerInstance, options = {}, doneCallback = null) {
  destroyCurrentInstance();
  currentBackupRestoreInstance = new BackupRestoreModal(controllerInstance, doneCallback);
  await currentBackupRestoreInstance.open(options);
}
