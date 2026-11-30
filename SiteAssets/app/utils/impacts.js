/**
 * Shared utilities for the multi-impact data model (A5).
 *
 * Every reader in the app MUST call toImpactList() rather than reading
 * project.TargetType / project.TargetValues / project.AchievedValue etc. directly.
 *
 * Write path: use serializeImpacts() to produce the SP-ready field map.
 *
 * Legacy-field decision: serializeImpacts mirrors the first impact's data to the
 * flat legacy fields (TargetType, TargetValues, TargetScope, AchievedValue,
 * AchievedDate, Validated) so that Power BI and any other consumer that reads
 * those fields continues to work without schema changes. Impacts is the new
 * canonical Note field; the flat fields are kept in sync as a mirror-only copy.
 */

/**
 * Generate a lightweight stable ID for a new impact row.
 * Used client-side only; stored in the Impacts JSON array when the user saves.
 * @returns {string}
 */
export function generateImpactId() {
  return 'imp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

/**
 * Normalize a raw impact object from storage or UI construction.
 * Ensures shape is consistent: id present, arrays for targetValues,
 * validated coerced to boolean.
 * @param {object} raw
 * @returns {{ id: string, targetType: string, targetScope: string, targetValues: Array<{value:string,type:string}>, achievedValue: string, achievedDate: string, validated: boolean }}
 */
function normalizeImpact(raw) {
  return {
    id: raw.id || generateImpactId(),
    targetType: raw.targetType || '',
    targetScope: raw.targetScope || '',
    targetValues: Array.isArray(raw.targetValues) ? raw.targetValues : [],
    achievedValue: raw.achievedValue || '',
    achievedDate: raw.achievedDate || '',
    validated: raw.validated === true || raw.validated === 'true',
  }
}

/**
 * Read the impacts list from a project record.
 *
 * Priority:
 *   1. project.Impacts (Note field, JSON array) -- new model, used when present and non-empty
 *   2. Legacy flat fields -- builds a single impact from project.TargetType,
 *      project.TargetScope, project.AchievedValue, project.AchievedDate, project.Validated
 *      and from one of two legacy target-value formats:
 *        a. project.TargetValues (Note, JSON [{value,type},...]) -- the previous multi-value model
 *        b. project.TargetValue + project.TargetValueType (Text, single pair) -- original flat model
 *   3. [] -- returned when no impact data exists in any format
 *
 * @param {object} project - Project item as returned by ListApi (fields already auto-parsed)
 * @returns {Array<{ id: string, targetType: string, targetScope: string, targetValues: Array<{value:string,type:string}>, achievedValue: string, achievedDate: string, validated: boolean }>}
 */
export function toImpactList(project) {
  const impacts = Array.isArray(project.Impacts) ? project.Impacts : []
  if (impacts.length > 0) {
    return impacts.map(normalizeImpact)
  }

  // Legacy fallback: build from flat fields.
  // Handle two formats for target values:
  //   a. TargetValues Note field -- JSON array [{value, type}]
  //   b. TargetValue + TargetValueType Text fields -- original single-pair format
  let legacyTargetValues = []
  if (Array.isArray(project.TargetValues) && project.TargetValues.length > 0) {
    legacyTargetValues = project.TargetValues
  } else if (project.TargetValue && project.TargetValueType) {
    legacyTargetValues = [{ value: String(project.TargetValue), type: String(project.TargetValueType) }]
  }

  const hasLegacy =
    project.TargetType ||
    project.TargetScope ||
    legacyTargetValues.length > 0 ||
    project.AchievedValue ||
    project.AchievedDate

  if (!hasLegacy) return []

  return [
    normalizeImpact({
      targetType: project.TargetType || '',
      targetScope: project.TargetScope || '',
      targetValues: legacyTargetValues,
      achievedValue: project.AchievedValue || '',
      achievedDate: project.AchievedDate || '',
      validated: project.Validated,
    }),
  ]
}

/**
 * Returns true when every meaningful field on an impact is empty/falsy.
 * Used to drop incomplete blocks added via "Add impact" but never filled.
 * Consistent with toImpactList: an all-empty row would produce a meaningless
 * legacy single-impact on the next read, so we drop it here before persisting.
 * @param {object} impact
 * @returns {boolean}
 */
function isEmptyImpact(impact) {
  return !impact.targetType &&
    !impact.targetScope &&
    (!Array.isArray(impact.targetValues) || impact.targetValues.length === 0) &&
    !impact.achievedValue &&
    !impact.achievedDate &&
    impact.validated !== true
}

/**
 * Serialize an impacts array into SharePoint-ready field values.
 *
 * Empty blocks (all fields blank/falsy) are dropped before persisting so
 * "Add impact then Save without filling" does not write a ghost row.
 *
 * Writes `Impacts` as the canonical Note field AND mirrors the first impact's
 * data to the legacy flat fields (TargetType, TargetValues, TargetScope,
 * AchievedValue, AchievedDate, Validated).
 *
 * Mirroring rationale: Power BI reads flat fields; keeping them in sync
 * avoids a Power BI schema migration. toImpactList() on the client enforces
 * single-source-of-truth -- the app never reads flat fields directly.
 *
 * When all impacts are removed or empty, legacy fields are cleared.
 *
 * @param {Array<object>} impacts - Normalized impact objects (from getCurrentImpacts() in edit-tab)
 * @returns {object} - Record ready for ListApi.updateItem / createItem
 */
export function serializeImpacts(impacts) {
  const nonEmpty = impacts.filter(imp => !isEmptyImpact(imp))
  const first = nonEmpty[0] || {}
  return {
    Impacts: nonEmpty,
    // Mirror first non-empty impact to legacy flat fields
    TargetType: first.targetType || '',
    TargetValues: first.targetValues || [],
    TargetScope: first.targetScope || '',
    AchievedValue: first.achievedValue || '',
    AchievedDate: first.achievedDate || '',
    Validated: String(first.validated === true),
  }
}

/**
 * Flatten a single impact object to a readable string for Excel export.
 * @param {object} impact
 * @returns {string}
 */
export function flattenImpact(impact) {
  if (!impact) return ''
  const parts = []
  if (impact.targetType) parts.push('Type: ' + impact.targetType)
  if (impact.targetScope) parts.push('Scope: ' + impact.targetScope)
  if (Array.isArray(impact.targetValues) && impact.targetValues.length > 0) {
    const tv = impact.targetValues
      .map(e => ((e.value || '') + ' ' + (e.type || '')).trim())
      .filter(Boolean)
      .join(', ')
    if (tv) parts.push('Target: ' + tv)
  }
  if (impact.achievedValue) parts.push('Achieved: ' + impact.achievedValue)
  if (impact.achievedDate) parts.push('Date: ' + impact.achievedDate)
  if (impact.validated === true) parts.push('Validated')
  return parts.join(' | ')
}

/**
 * Flatten all impacts for a project to a single readable string.
 * Used in the site export Projects sheet.
 * @param {object} project
 * @returns {string}
 */
export function flattenImpactsForProject(project) {
  const impacts = toImpactList(project)
  if (impacts.length === 0) return ''
  if (impacts.length === 1) return flattenImpact(impacts[0])
  return impacts.map((imp, i) => '[' + (i + 1) + '] ' + flattenImpact(imp)).join(' / ')
}
