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
 * Modal de Histórico, Backup e Restauração de Calibração (DualSense e DualSense Edge).
 * Gerencia ponto de restauração da sessão, backup original fixado, histórico recente e exportação/importação JSON.
 */
export class CalibrationHistoryModal {
  constructor(controllerInstance = null, doneCallback = null) {
    this.modalElement = null;
    this.bootstrapModal = null;
    this.currentFinetuneData = null;
    this.currentControllerSerialNumber = null;
    this.controller = controllerInstance;
    this.doneCallback = doneCallback;
    this.metadata = null;
    this.sessionRestorePoint = null;
    this.onBackupDownloaded = null;

    this._boundModalHidden = () => {
      destroyCurrentInstance();
    };
    this._boundExportCurrent = () => {
      this.exportCurrentCalibration().catch(err => this._notifyError(err));
    };
    this._boundImportClick = () => {
      const fileInput = document.getElementById('importBackupFileInput');
      if (fileInput) {
        fileInput.value = '';
        fileInput.click();
      }
    };
    this._boundImportFileChange = (event) => {
      this._handleImportFileSelected(event).catch(err => this._notifyError(err));
    };
    this._boundClearAll = () => {
      this.clearAll().catch(err => this._notifyError(err));
    };

    this._initEventListeners();
  }

  _initEventListeners() {
    this.modalElement = document.getElementById('calibrationHistoryModal');
    if (this.modalElement) {
      this.bootstrapModal = new bootstrap.Modal(this.modalElement);
      this.modalElement.addEventListener('hidden.bs.modal', this._boundModalHidden);
    }

    document.getElementById('exportCurrentBackupBtn')?.addEventListener('click', this._boundExportCurrent);
    document.getElementById('importBackupBtn')?.addEventListener('click', this._boundImportClick);
    document.getElementById('importBackupFileInput')?.addEventListener('change', this._boundImportFileChange);
    document.getElementById('clearAllBtn')?.addEventListener('click', this._boundClearAll);
  }

  removeEventListeners() {
    if (this.modalElement) {
      this.modalElement.removeEventListener('hidden.bs.modal', this._boundModalHidden);
    }
    document.getElementById('exportCurrentBackupBtn')?.removeEventListener('click', this._boundExportCurrent);
    document.getElementById('importBackupBtn')?.removeEventListener('click', this._boundImportClick);
    document.getElementById('importBackupFileInput')?.removeEventListener('change', this._boundImportFileChange);
    document.getElementById('clearAllBtn')?.removeEventListener('click', this._boundClearAll);
  }

  /**
   * Abre o modal populando ponto de restauração da sessão, backup original e histórico recente.
   * @param {number[]|null} currentFinetuneData - Valores atuais em memória do controle
   * @param {string|null} controllerSerialNumber - Número de série do controle
   * @param {Object} options - Metadados opcionais e callbacks da sessão
   */
  async open(currentFinetuneData = null, controllerSerialNumber = null, options = {}) {
    this.currentFinetuneData = currentFinetuneData;
    this.currentControllerSerialNumber = controllerSerialNumber;
    this.metadata = options.metadata || null;
    this.sessionRestorePoint = options.sessionRestorePoint || null;
    this.onBackupDownloaded = options.onBackupDownloaded || null;

    await this._populateHistory();
    this.bootstrapModal.show();
  }

  close() {
    if (this.bootstrapModal) {
      this.bootstrapModal.hide();
    }
  }

  /**
   * Obtém metadados completos do controle atual para validação e exportação.
   * @private
   */
  _getControllerContext() {
    const model = this.metadata?.model || this.controller?.getModel?.() || 'DS5';
    const maxValue = this.metadata?.maxValue || this.controller?.getFinetuneMaxValue?.() || 65535;
    return {
      model,
      maxValue,
      serialNumber: this.currentControllerSerialNumber || this.metadata?.serialNumber || null,
      color: this.metadata?.color || null,
      boardModel: this.metadata?.boardModel || null,
      fwVersion: this.metadata?.fwVersion || null,
    };
  }

  /**
   * Notifica erro para o usuário via callback ou alerta padrão.
   * @private
   */
  _notifyError(error) {
    const message = error?.message || String(error);
    if (typeof this.doneCallback === 'function') {
      this.doneCallback(false, message);
    } else {
      console.error(message);
    }
  }

  /**
   * Renderiza todas as seções do modal utilizando exclusivamente criação segura de nós DOM.
   * @private
   */
  async _populateHistory() {
    this._renderSessionRestoreSection();
    this._renderOriginalBackupSection();
    this._renderRecentHistorySection();
    this._syncActionButtons();
  }

  /**
   * Atualiza estado dos botões globais do modal.
   * @private
   */
  _syncActionButtons() {
    const exportBtn = document.getElementById('exportCurrentBackupBtn');
    if (exportBtn) {
      exportBtn.disabled = !Array.isArray(this.currentFinetuneData) || this.currentFinetuneData.length !== 12;
    }

    const importBtn = document.getElementById('importBackupBtn');
    if (importBtn) {
      importBtn.disabled = !this.controller?.isConnected?.();
    }
  }

  /**
   * Renderiza o card do ponto de restauração inicial capturado ao conectar nesta sessão.
   * @private
   */
  _renderSessionRestoreSection() {
    const container = document.getElementById('sessionRestoreContainer');
    if (!container) return;

    container.replaceChildren();
    if (!this.sessionRestorePoint || !Array.isArray(this.sessionRestorePoint.data)) {
      container.classList.add('d-none');
      return;
    }

    container.classList.remove('d-none');
    const isCurrent = this.currentFinetuneData && this._dataEquals(this.sessionRestorePoint.data, this.currentFinetuneData);

    const card = this._buildBackupCard({
      title: l('Session initial state'),
      subtitle: formatLocalizedDate(this.sessionRestorePoint.timestamp),
      values: this.sessionRestorePoint.data,
      borderClass: 'border-info',
      badges: [
        { text: l('Session'), className: 'bg-info text-dark' },
      ],
      isCurrent,
      onRestore: () => this.restoreSessionPoint(),
      onDownload: () => this._downloadValues(
        this.sessionRestorePoint.data,
        this.sessionRestorePoint.timestamp,
        'session'
      ),
    });

    container.appendChild(card);
  }

  /**
   * Renderiza o card fixo do backup original protegido contra rotação.
   * @private
   */
  _renderOriginalBackupSection() {
    const container = document.getElementById('originalBackupContainer');
    if (!container) return;

    container.replaceChildren();
    const original = FinetuneHistory.getOriginalBackup(this.currentControllerSerialNumber);
    if (!original || !Array.isArray(original.data)) {
      container.classList.add('d-none');
      return;
    }

    container.classList.remove('d-none');
    const isCurrent = this.currentFinetuneData && this._dataEquals(original.data, this.currentFinetuneData);
    const badges = [
      { text: l('Original'), className: 'bg-primary' },
      original.downloaded
        ? { text: l('Downloaded'), className: 'bg-success' }
        : { text: l('Not downloaded'), className: 'bg-warning text-dark' },
    ];

    const card = this._buildBackupCard({
      title: l('Original controller backup (pinned)'),
      subtitle: formatLocalizedDate(original.timestamp),
      values: original.data,
      borderClass: original.downloaded ? 'border-primary' : 'border-warning',
      badges,
      isCurrent,
      onRestore: () => this.restoreValues(original.data, 'original_backup_restored'),
      onDownload: () => {
        this._downloadValues(original.data, original.timestamp, 'original', {
          color: original.color || undefined,
          boardModel: original.boardModel,
          fwVersion: original.fwVersion,
          maxValue: original.maxValue,
          model: original.model,
        });
        FinetuneHistory.markOriginalDownloaded(this.currentControllerSerialNumber);
        this.onBackupDownloaded?.();
        this._renderOriginalBackupSection();
      },
    });

    container.appendChild(card);
  }

  /**
   * Renderiza a lista do histórico recente (máximo 10 entradas).
   * @private
   */
  _renderRecentHistorySection() {
    const history = FinetuneHistory.getAll(this.currentControllerSerialNumber);
    const container = document.getElementById('historyListContainer');
    const clearAllBtn = document.getElementById('clearAllBtn');
    if (!container) return;

    container.replaceChildren();

    if (!history || history.length === 0) {
      const emptyMsg = document.createElement('p');
      emptyMsg.className = 'text-muted';
      emptyMsg.textContent = l('No saved calibrations found.');
      container.appendChild(emptyMsg);
      if (clearAllBtn) clearAllBtn.style.display = 'none';
      return;
    }

    if (clearAllBtn) clearAllBtn.style.display = 'block';

    const listGroup = document.createElement('div');
    listGroup.className = 'list-group';

    history.forEach(entry => {
      const isCurrent = this.currentFinetuneData && this._dataEquals(entry.data, this.currentFinetuneData);
      const item = document.createElement('div');
      item.className = 'list-group-item';

      const row = document.createElement('div');
      row.className = 'd-flex justify-content-between align-items-start gap-2 flex-wrap';

      const infoCol = document.createElement('div');
      infoCol.className = 'flex-grow-1';

      const dateEl = document.createElement('h6');
      dateEl.className = 'mb-1';
      dateEl.textContent = formatLocalizedDate(entry.timestamp);

      const valuesEl = document.createElement('p');
      valuesEl.className = 'mb-0 small font-monospace';
      valuesEl.textContent = `${l('Values')}: ${entry.data.join(', ')}`;

      infoCol.appendChild(dateEl);
      infoCol.appendChild(valuesEl);

      const btnGroup = document.createElement('div');
      btnGroup.className = 'btn-group btn-group-sm';
      btnGroup.setAttribute('role', 'group');

      if (isCurrent) {
        const currentBtn = document.createElement('button');
        currentBtn.type = 'button';
        currentBtn.className = 'btn btn-sm btn-success';
        currentBtn.disabled = true;
        currentBtn.textContent = l('Current');
        btnGroup.appendChild(currentBtn);
      } else {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'btn btn-sm btn-primary';
        restoreBtn.textContent = l('Restore');
        restoreBtn.addEventListener('click', () => {
          this.restoreCalibration(entry.id).catch(err => this._notifyError(err));
        });
        btnGroup.appendChild(restoreBtn);
      }

      const downloadBtn = document.createElement('button');
      downloadBtn.type = 'button';
      downloadBtn.className = 'btn btn-sm btn-outline-secondary';
      downloadBtn.title = l('Download (.json)');
      downloadBtn.textContent = l('Download');
      downloadBtn.addEventListener('click', () => {
        this._downloadValues(entry.data, entry.timestamp, 'history');
      });
      btnGroup.appendChild(downloadBtn);

      if (!isCurrent) {
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn btn-sm btn-outline-danger';
        deleteBtn.textContent = l('Delete');
        deleteBtn.addEventListener('click', () => {
          this.delete(entry.id).catch(err => this._notifyError(err));
        });
        btnGroup.appendChild(deleteBtn);
      }

      row.appendChild(infoCol);
      row.appendChild(btnGroup);
      item.appendChild(row);
      listGroup.appendChild(item);
    });

    container.appendChild(listGroup);
  }

  /**
   * Constrói um card Bootstrap seguro (sem innerHTML dinâmico) para backups especiais.
   * @private
   */
  _buildBackupCard({ title, subtitle, values, borderClass, badges, isCurrent, onRestore, onDownload }) {
    const card = document.createElement('div');
    card.className = `card ${borderClass || ''}`.trim();

    const body = document.createElement('div');
    body.className = 'card-body py-2 px-3';

    const row = document.createElement('div');
    row.className = 'd-flex justify-content-between align-items-start gap-2 flex-wrap';

    const infoCol = document.createElement('div');
    infoCol.className = 'flex-grow-1';

    const titleRow = document.createElement('div');
    titleRow.className = 'd-flex align-items-center flex-wrap gap-2 mb-1';

    const titleEl = document.createElement('strong');
    titleEl.textContent = title;
    titleRow.appendChild(titleEl);

    badges.forEach(({ text, className }) => {
      const badgeEl = document.createElement('span');
      badgeEl.className = `badge ${className}`;
      badgeEl.textContent = text;
      titleRow.appendChild(badgeEl);
    });

    const subtitleEl = document.createElement('div');
    subtitleEl.className = 'small text-muted mb-1';
    subtitleEl.textContent = subtitle;

    const valuesEl = document.createElement('div');
    valuesEl.className = 'small font-monospace';
    valuesEl.textContent = `${l('Values')}: ${values.join(', ')}`;

    infoCol.appendChild(titleRow);
    infoCol.appendChild(subtitleEl);
    infoCol.appendChild(valuesEl);

    const actions = document.createElement('div');
    actions.className = 'btn-group btn-group-sm';
    actions.setAttribute('role', 'group');

    if (isCurrent) {
      const currentBtn = document.createElement('button');
      currentBtn.type = 'button';
      currentBtn.className = 'btn btn-sm btn-success';
      currentBtn.disabled = true;
      currentBtn.textContent = l('Current');
      actions.appendChild(currentBtn);
    } else {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn btn-sm btn-primary';
      restoreBtn.textContent = l('Restore');
      restoreBtn.addEventListener('click', () => {
        Promise.resolve(onRestore()).catch(err => this._notifyError(err));
      });
      actions.appendChild(restoreBtn);
    }

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn btn-sm btn-outline-primary';
    downloadBtn.textContent = l('Download (.json)');
    downloadBtn.addEventListener('click', () => onDownload());
    actions.appendChild(downloadBtn);

    row.appendChild(infoCol);
    row.appendChild(actions);
    body.appendChild(row);
    card.appendChild(body);
    return card;
  }

  /**
   * Gera payload e dispara download de um vetor de 12 valores de calibração.
   * @private
   */
  _downloadValues(values, capturedAt, kind, overrides = {}) {
    const ctx = this._getControllerContext();
    const model = overrides.model || ctx.model;
    const maxValue = overrides.maxValue || ctx.maxValue;
    const color = overrides.color ?? ctx.color;
    const payload = createBackupPayload({
      values,
      serialNumber: ctx.serialNumber,
      model,
      maxValue,
      color,
      boardModel: overrides.boardModel ?? ctx.boardModel,
      fwVersion: overrides.fwVersion ?? ctx.fwVersion,
      capturedAt,
      kind,
    });
    const filename = buildBackupFilename({
      model,
      serialNumber: ctx.serialNumber,
      color,
      timestamp: capturedAt,
      kind,
    });
    downloadBackupJson(payload, filename);
    la('calibration_backup_exported', { kind, model });
  }

  /**
   * Exporta o estado atual em memória do controle para um arquivo JSON.
   */
  async exportCurrentCalibration() {
    let values = this.currentFinetuneData;
    if ((!Array.isArray(values) || values.length !== 12) && this.controller?.isConnected?.()) {
      values = await this.controller.getInMemoryModuleData();
    }
    if (!Array.isArray(values) || values.length !== 12) {
      throw new Error(l('Could not read current calibration values to export.'));
    }

    this._downloadValues(values, Date.now(), 'current');
  }

  /**
   * Processa o arquivo JSON selecionado pelo usuário, valida e aplica na memória RAM do controle.
   * @private
   */
  async _handleImportFileSelected(event) {
    const input = event.target;
    const file = input?.files?.[0];
    if (!file) return;

    try {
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
        throw new Error(messageMap[validation.errorCode] || validation.message);
      }

      if (validation.warnings.serialMismatch) {
        const proceed = confirm(
          `${l('This backup belongs to a different controller serial number')} (${validation.warnings.backupSerial} ≠ ${ctx.serialNumber}). ${l('Apply it to controller memory anyway?')}`
        );
        if (!proceed) {
          return;
        }
      }

      await this._applyCalibration(validation.values);
      this.close();
      this.doneCallback?.(
        true,
        l('Backup imported and applied to controller memory! Test the sticks and click "Save changes permanently" to write it to the controller.')
      );
      la('calibration_backup_imported', {
        model: ctx.model,
        serialMismatch: validation.warnings.serialMismatch,
      });
    } finally {
      if (input) {
        input.value = '';
      }
    }
  }

  /**
   * Compare two data arrays for equality
   * @private
   */
  _dataEquals(data1, data2) {
    if (!Array.isArray(data1) || !Array.isArray(data2)) {
      return false;
    }
    if (data1.length !== data2.length) {
      return false;
    }
    return data1.every((val, idx) => val === data2[idx]);
  }

  /**
   * Apply finetune calibration to the controller
   * @param {Array} finetuneData - The finetune data to apply
   * @private
   */
  async _applyCalibration(finetuneData) {
    if (!this.controller || !this.controller.isConnected()) {
      throw new Error('Controller not connected');
    }
    if (!Array.isArray(finetuneData) || finetuneData.length !== 12) {
      throw new Error('Invalid finetune data');
    }
    await this.controller.writeFinetuneData(finetuneData);
    this.controller.setHasChangesToWrite(true);
  }

  /**
   * Restaura o ponto inicial capturado na sessão atual.
   */
  async restoreSessionPoint() {
    if (!this.controller || !this.controller.isConnected()) {
      throw new Error('Controller not connected');
    }
    const res = await this.controller.restoreSessionPoint();
    this.close();
    const message = res.requiresFlash
      ? l('Session initial state restored in controller memory! Click "Save changes permanently" to write it back to the controller.')
      : l('Session initial state restored in controller memory.');
    this.doneCallback?.(true, message);
    la('session_restore_point_applied');
  }

  /**
   * Restaura um conjunto arbitrário de 12 valores (como o backup original fixado).
   */
  async restoreValues(finetuneData, analyticsEvent = 'calibration_history_restored') {
    await this._applyCalibration(finetuneData);
    this.close();
    this.doneCallback?.(true, l('The calibration was restored successfully! Remember to save the changes in order not to loose them when the controller is rebooted.'));
    la(analyticsEvent);
  }

  /**
   * Restore a saved calibration
   * @param {string} entryId - The ID of the entry to revert to
   */
  async restoreCalibration(entryId) {
    const entry = FinetuneHistory.getById(entryId, this.currentControllerSerialNumber);
    if (!entry) throw new Error('Calibration settings not found.');

    await this.restoreValues(entry.data, 'calibration_history_restored');
  }

  /**
   * Delete a saved entry
   * @param {string} entryId - The ID of the entry to delete
   */
  async delete(entryId) {
    const entry = FinetuneHistory.getById(entryId, this.currentControllerSerialNumber);
    if (!entry) {
      return;
    }

    if (confirm(l(`Delete this calibration entry?`))) {
      FinetuneHistory.delete(entryId, this.currentControllerSerialNumber);
      await this._populateHistory();
    }
  }

  /**
   * Limpa o histórico recente do controle mantendo o backup original fixado intacto.
   */
  async clearAll() {
    if (confirm(l('Delete recent calibration history for this controller? The pinned original backup will be preserved.'))) {
      FinetuneHistory.clearAll(this.currentControllerSerialNumber);
      await this._populateHistory();
    }
  }
}

let currentCalibrationHistoryInstance = null;

function destroyCurrentInstance() {
  if (currentCalibrationHistoryInstance) {
    currentCalibrationHistoryInstance.removeEventListeners();
    currentCalibrationHistoryInstance = null;
  }
}

export async function show_calibration_history_modal(
  controllerInstance = null,
  currentFinetuneData = null,
  controllerSerialNumber = null,
  doneCallback = null,
  options = {}
) {
  destroyCurrentInstance();

  currentCalibrationHistoryInstance = new CalibrationHistoryModal(controllerInstance, doneCallback);
  await currentCalibrationHistoryInstance.open(currentFinetuneData, controllerSerialNumber, options);
}

window.calibration_history_restore = (entryId) => {
  if (currentCalibrationHistoryInstance) {
    currentCalibrationHistoryInstance.restoreCalibration(entryId);
  }
};

window.calibration_history_delete = (entryId) => {
  if (currentCalibrationHistoryInstance) {
    currentCalibrationHistoryInstance.delete(entryId);
  }
};

window.calibration_history_clear_all = () => {
  if (currentCalibrationHistoryInstance) {
    currentCalibrationHistoryInstance.clearAll();
  }
};

window.show_calibration_history_modal = show_calibration_history_modal;
