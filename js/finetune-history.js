'use strict';

import { Storage } from './storage.js';
import {
  BACKUP_SCHEMA_VERSION,
  computeBackupChecksum,
  isValidFinetuneArray,
} from './calibration-backup.js';

const MAX_HISTORY_ENTRIES_PER_CONTROLLER = 10;

/**
 * Manages finetune parameter history for DS5 and Edge controllers
 * Stores entries per controller identified by serial number
 */
export class FinetuneHistory {
  /**
   * Save current finetune settings for a controller
   * @param {Array} finetuneData - Array of 12 finetune values
   * @param {string} controllerSerialNumber - Serial number of the controller
   * @returns {string} The ID of the saved entry
   */
  static save(finetuneData, controllerSerialNumber) {
    if (!Array.isArray(finetuneData) || finetuneData.length !== 12) {
      throw new Error(`Finetune data must be an array of 12 values, got "${finetuneData}"`);
    }

    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      throw new Error('Controller serial number is required');
    }

    const allHistory = this._getAllHistory();
    const controllerHistory = allHistory[controllerSerialNumber] || [];

    // Check if the most recent entry has the same data
    if (controllerHistory.length > 0 && this._dataEquals(controllerHistory[0].data, finetuneData)) {
      // Update the timestamp of the existing entry
      controllerHistory[0].timestamp = Date.now();
      allHistory[controllerSerialNumber] = controllerHistory;
      this._saveAllHistory(allHistory);
      return controllerHistory[0].id;
    }

    const entry = {
      id: this._generateId(),
      timestamp: Date.now(),
      data: finetuneData
    };

    controllerHistory.unshift(entry);

    // Keep only the latest MAX_HISTORY_ENTRIES_PER_CONTROLLER for this controller
    if (controllerHistory.length > MAX_HISTORY_ENTRIES_PER_CONTROLLER) {
      controllerHistory.pop();
    }

    allHistory[controllerSerialNumber] = controllerHistory;
    this._saveAllHistory(allHistory);
    return entry.id;
  }

  /**
   * Get all saved finetune settings for a specific controller
   * @param {string} controllerSerialNumber - Serial number of the controller
   * @returns {Array} Array of saved settings entries for the controller
   */
  static getAll(controllerSerialNumber) {
    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      return [];
    }

    const allHistory = this._getAllHistory();
    return allHistory[controllerSerialNumber] || [];
  }

  /**
   * Get finetune settings by ID
   * @param {string} id - Entry ID
   * @param {string} controllerSerialNumber - Serial number of the controller
   * @returns {Object|null} Entry object or null if not found
   */
  static getById(id, controllerSerialNumber) {
    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      return null;
    }

    const history = this.getAll(controllerSerialNumber);
    return history.find(entry => entry.id === id) || null;
  }

  /**
   * Delete a saved entry
   * @param {string} id - Entry ID
   * @param {string} controllerSerialNumber - Serial number of the controller
   * @returns {boolean} True if deleted, false if not found
   */
  static delete(id, controllerSerialNumber) {
    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      return false;
    }

    const allHistory = this._getAllHistory();
    const controllerHistory = allHistory[controllerSerialNumber] || [];
    const index = controllerHistory.findIndex(entry => entry.id === id);

    if (index >= 0) {
      controllerHistory.splice(index, 1);
      allHistory[controllerSerialNumber] = controllerHistory;
      this._saveAllHistory(allHistory);
      return true;
    }
    return false;
  }

  /**
   * Clear all saved finetune settings for a specific controller
   * @param {string} controllerSerialNumber - Serial number of the controller
   */
  static clearAll(controllerSerialNumber) {
    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      return;
    }

    const allHistory = this._getAllHistory();
    delete allHistory[controllerSerialNumber];
    this._saveAllHistory(allHistory);
  }

  /**
   * Get finetune data from a specific entry
   * @param {string} id - Entry ID
   * @param {string} controllerSerialNumber - Serial number of the controller
   * @returns {Array|null} Finetune data array or null if not found
   */
  static getDataById(id, controllerSerialNumber) {
    const entry = this.getById(id, controllerSerialNumber);
    return entry ? entry.data : null;
  }

  /**
   * Obtém o backup original fixado (protegido contra rotação) para um controle.
   * @param {string} controllerSerialNumber - Número de série do controle
   * @returns {Object|null} Registro do backup original ou null se não existir
   */
  static getOriginalBackup(controllerSerialNumber) {
    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      return null;
    }

    try {
      return Storage.originalBackups.get(controllerSerialNumber);
    } catch (e) {
      console.error('Failed to read original backup:', e);
      return null;
    }
  }

  /**
   * Garante o registro do backup original fixado na primeira conexão do controle.
   * Nunca sobrescreve um backup original já existente para preservar o estado inicial.
   * @param {number[]} finetuneData - Vetor com os 12 valores de calibração
   * @param {string} controllerSerialNumber - Número de série do controle
   * @param {Object} metadata - Metadados opcionais (model, boardModel, fwVersion, maxValue)
   * @returns {{ backup: Object, created: boolean }} Registro original e flag indicando se foi criado agora
   */
  static ensureOriginalBackup(finetuneData, controllerSerialNumber, metadata = {}) {
    if (!controllerSerialNumber || typeof controllerSerialNumber !== 'string') {
      throw new Error('Controller serial number is required');
    }

    const maxValue = Number.isInteger(metadata.maxValue) ? metadata.maxValue : 65535;
    if (!isValidFinetuneArray(finetuneData, maxValue)) {
      throw new Error(`Finetune data must be an array of 12 integers within 0..${maxValue}`);
    }

    const existing = this.getOriginalBackup(controllerSerialNumber);
    if (existing && isValidFinetuneArray(existing.data, existing.maxValue || maxValue)) {
      return { backup: existing, created: false };
    }

    const model = metadata.model || 'DS5';
    const values = [...finetuneData];
    const backup = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      serialNumber: controllerSerialNumber,
      model,
      color: metadata.color || null,
      boardModel: metadata.boardModel || null,
      fwVersion: metadata.fwVersion || null,
      maxValue,
      timestamp: Date.now(),
      data: values,
      checksum: computeBackupChecksum({
        schemaVersion: BACKUP_SCHEMA_VERSION,
        model,
        maxValue,
        values,
      }),
      downloaded: false,
      downloadedAt: null,
    };

    Storage.originalBackups.set(controllerSerialNumber, backup);
    return { backup, created: true };
  }

  /**
   * Marca o backup original fixado como baixado pelo usuário em arquivo JSON.
   * @param {string} controllerSerialNumber - Número de série do controle
   * @returns {Object|null} Backup atualizado ou null se não encontrado
   */
  static markOriginalDownloaded(controllerSerialNumber) {
    const existing = this.getOriginalBackup(controllerSerialNumber);
    if (!existing) {
      return null;
    }

    const updated = {
      ...existing,
      downloaded: true,
      downloadedAt: Date.now(),
    };
    Storage.originalBackups.set(controllerSerialNumber, updated);
    return updated;
  }

  /**
   * Verifica se o usuário já baixou o arquivo JSON do backup original deste controle.
   * @param {string} controllerSerialNumber - Número de série do controle
   * @returns {boolean} Verdadeiro se já houve download confirmado
   */
  static isOriginalDownloaded(controllerSerialNumber) {
    return Boolean(this.getOriginalBackup(controllerSerialNumber)?.downloaded);
  }

  // ==================== PRIVATE METHODS ====================

  /**
   * Get all history from storage (for all controllers)
   * @private
   */
  static _getAllHistory() {
    try {
      return Storage.finetuneHistory.getAll();
    } catch (e) {
      console.error('Failed to parse finetune history:', e);
      return {};
    }
  }

  /**
   * Save all history to storage
   * @private
   */
  static _saveAllHistory(allHistory) {
    try {
      Storage.finetuneHistory.setAll(allHistory);
    } catch (e) {
      console.error('Failed to save finetune history:', e);
    }
  }

  /**
   * Generate unique ID
   * @private
   */
  static _generateId() {
    return `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Compare two data arrays for equality
   * @private
   */
  static _dataEquals(data1, data2) {
    if (!Array.isArray(data1) || !Array.isArray(data2)) {
      return false;
    }
    if (data1.length !== data2.length) {
      return false;
    }
    return data1.every((val, idx) => val === data2[idx]);
  }
}