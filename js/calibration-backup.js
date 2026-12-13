'use strict';

export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_APP_ID = 'dualshock-calibration-gui';
export const FINETUNE_LABELS = ['LL', 'LT', 'RL', 'RT', 'LR', 'LB', 'RR', 'RB', 'LX', 'LY', 'RX', 'RY'];
export const MAX_BACKUP_FILE_BYTES = 100 * 1024;

// Tabela CRC32 pré-calculada (polinômio IEEE 802.3 0xEDB88320) para validação determinística
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

/**
 * Calcula o hash CRC32 determinístico de uma string UTF-8 em formato hexadecimal (8 dígitos).
 * @param {string} input - Texto de entrada para cálculo do CRC32
 * @returns {string} Checksum CRC32 em hexadecimal minúsculo (8 caracteres)
 */
export function computeCrc32(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0');
}

/**
 * Calcula o checksum de integridade do payload de backup de calibração.
 * @param {Object} params - Parâmetros canônicos do backup
 * @param {number} params.schemaVersion - Versão do schema do backup
 * @param {string} params.model - Modelo do controle ('DS5' ou 'DS5_Edge')
 * @param {number} params.maxValue - Valor máximo permitido (65535 ou 4095)
 * @param {number[]} params.values - Vetor com os 12 valores inteiros de calibração
 * @returns {string} Checksum CRC32 calculado
 */
export function computeBackupChecksum({ schemaVersion, model, maxValue, values }) {
  const canonical = `${schemaVersion}|${model}|${maxValue}|${values.join(',')}`;
  return computeCrc32(canonical);
}

/**
 * Valida se um vetor contém exatamente 12 inteiros dentro do intervalo permitido.
 * @param {*} values - Valor candidato a vetor de calibração
 * @param {number} maxValue - Limite superior permitido (padrão 65535)
 * @returns {boolean} Verdadeiro se todos os 12 elementos forem inteiros válidos
 */
export function isValidFinetuneArray(values, maxValue = 65535) {
  if (!Array.isArray(values) || values.length !== 12) {
    return false;
  }
  return values.every(val => Number.isInteger(val) && val >= 0 && val <= maxValue);
}

/**
 * Cria o payload JSON versionado e assinado com checksum para exportação de backup.
 * @param {Object} params - Dados do controle e calibração
 * @returns {Object} Objeto pronto para serialização JSON
 */
export function createBackupPayload({
  values,
  serialNumber = null,
  model = 'DS5',
  maxValue = 65535,
  color = null,
  boardModel = null,
  fwVersion = null,
  capturedAt = Date.now(),
  kind = 'snapshot',
}) {
  if (!isValidFinetuneArray(values, maxValue)) {
    throw new Error(`Invalid calibration values for model ${model} (expected 12 integers within 0..${maxValue})`);
  }

  const normalizedValues = [...values];
  const checksum = computeBackupChecksum({
    schemaVersion: BACKUP_SCHEMA_VERSION,
    model,
    maxValue,
    values: normalizedValues,
  });

  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    capturedAt,
    kind,
    controller: {
      model,
      serialNumber: serialNumber || null,
      color: color || null,
      boardModel: boardModel || null,
      fwVersion: fwVersion || null,
      maxValue,
    },
    labels: [...FINETUNE_LABELS],
    values: normalizedValues,
    checksum,
  };
}

/**
 * Normaliza texto arbitrário (como cor do controle) para um segmento seguro de nome de arquivo.
 * Remove acentos e substitui sequências não alfanuméricas por hífen.
 * @param {*} value - Texto a sanitizar
 * @returns {string} Segmento normalizado ou string vazia
 */
function sanitizeFilenameSlug(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Formata uma data no fuso local do usuário como AAAAMMDDHHmmss.
 * @param {number} [timestamp] - Timestamp em milissegundos
 * @returns {string} Data e hora locais no formato AAAAMMDDHHmmss
 */
export function formatLocalTimestamp(timestamp = Date.now()) {
  const parsed = new Date(timestamp);
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

/**
 * Gera um nome de arquivo seguro e legível para o backup JSON.
 * @param {Object} params - Informações do controle, cor e data
 * @returns {string} Nome do arquivo com extensão .json
 */
export function buildBackupFilename({
  model = 'DS5',
  serialNumber = 'unknown',
  color = null,
  timestamp = Date.now(),
  kind = 'backup',
}) {
  const safeModel = String(model || 'DS5').replace(/[^A-Za-z0-9_-]/g, '_');
  const safeSerial = String(serialNumber || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_');
  const safeKind = String(kind || 'backup').replace(/[^A-Za-z0-9_-]/g, '_');
  const safeColor = sanitizeFilenameSlug(color);
  const hasKnownColor = Boolean(safeColor) && !['unknown', 'desconhecido'].includes(safeColor.toLowerCase());
  const dateTimePart = formatLocalTimestamp(timestamp);
  const parts = [safeModel];
  if (hasKnownColor) {
    parts.push(safeColor);
  }
  parts.push(safeKind, 'backup', safeSerial, dateTimePart);
  return `${parts.join('-')}.json`;
}

/**
 * Dispara o download do payload de backup como arquivo JSON no navegador.
 * @param {Object} payload - Objeto retornado por createBackupPayload
 * @param {string} filename - Nome do arquivo para download
 */
export function downloadBackupJson(payload, filename) {
  const serialized = JSON.stringify(payload, null, 2);
  const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Aguarda um curto intervalo antes de revogar a URL para garantir início do download
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 1000);
}

/**
 * Faz o parse e validação estrita de um arquivo de backup JSON antes de aplicá-lo ao controle.
 * @param {string} rawText - Conteúdo bruto do arquivo JSON
 * @param {Object} options - Expectativas do controle conectado
 * @param {string} options.expectedModel - Modelo conectado ('DS5' ou 'DS5_Edge')
 * @param {number} options.expectedMaxValue - Limite máximo de calibração do controle conectado
 * @param {string|null} options.expectedSerial - Serial do controle conectado (opcional)
 * @returns {Object} Resultado com { ok: true, values, payload, warnings } ou { ok: false, errorCode, message }
 */
export function parseAndValidateBackupJson(rawText, { expectedModel, expectedMaxValue, expectedSerial = null }) {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return {
      ok: false,
      errorCode: 'EMPTY_FILE',
      message: 'The selected backup file is empty.',
    };
  }

  if (rawText.length > MAX_BACKUP_FILE_BYTES) {
    return {
      ok: false,
      errorCode: 'FILE_TOO_LARGE',
      message: 'The selected file exceeds the maximum allowed backup size.',
    };
  }

  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch (_error) {
    return {
      ok: false,
      errorCode: 'INVALID_JSON',
      message: 'The selected file is not valid JSON.',
    };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false,
      errorCode: 'INVALID_SCHEMA',
      message: 'Invalid backup file structure.',
    };
  }

  if (payload.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      errorCode: 'UNSUPPORTED_VERSION',
      message: 'Unsupported backup schema version.',
    };
  }

  const backupModel = payload.controller?.model;
  if (!backupModel || (expectedModel && backupModel !== expectedModel)) {
    return {
      ok: false,
      errorCode: 'MODEL_MISMATCH',
      message: `Backup controller model (${backupModel || 'unknown'}) does not match connected controller (${expectedModel}).`,
    };
  }

  if (!isValidFinetuneArray(payload.values, expectedMaxValue)) {
    return {
      ok: false,
      errorCode: 'INVALID_VALUES',
      message: `Backup calibration values are invalid or out of range (0..${expectedMaxValue}).`,
    };
  }

  if (typeof payload.checksum === 'string' && payload.checksum.length > 0) {
    const checksumMaxValue = Number.isInteger(payload.controller?.maxValue)
      ? payload.controller.maxValue
      : expectedMaxValue;
    const expectedChecksum = computeBackupChecksum({
      schemaVersion: payload.schemaVersion,
      model: backupModel,
      maxValue: checksumMaxValue,
      values: payload.values,
    });

    if (payload.checksum !== expectedChecksum) {
      return {
        ok: false,
        errorCode: 'CHECKSUM_MISMATCH',
        message: 'Backup integrity check failed. The file may be corrupted or modified.',
      };
    }
  }

  const backupSerial = payload.controller?.serialNumber || null;
  if (expectedSerial && (!backupSerial || backupSerial !== expectedSerial)) {
    return {
      ok: false,
      errorCode: 'SERIAL_MISMATCH',
      message: `Backup serial number (${backupSerial || 'missing'}) does not match connected controller (${expectedSerial}).`,
    };
  }

  return {
    ok: true,
    values: [...payload.values],
    payload,
    warnings: {
      serialMismatch: false,
      backupSerial,
    },
  };
}
