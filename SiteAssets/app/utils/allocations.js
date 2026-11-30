/**
 * Allocation helpers: normalization, validation, payload building, and CRUD.
 *
 * Pure module: no SPARC imports so this file can be imported by Node.js tests.
 * siteApi is injected by callers. No Toast calls: callers handle UX.
 * Every catch logs via console.error or console.warn per error-logging rules.
 */

import { LIST_ALLOCATIONS, ALLOCATION_MIN_PERCENT, ALLOCATION_MAX_PERCENT } from './constants.js'

// ---------------------------------------------------------------------------
// Normalize
// ---------------------------------------------------------------------------

/**
 * Normalize a raw Allocations list row into a consistent shape.
 * @param {object} row - raw item from ListApi (includes odata.etag after a read)
 * @returns {{ id: number, etag: string, projectUUID: string, email: string, displayName: string, fte: number, startDate: string, endDate: string, raw: object }}
 */
export function normalizeAllocation(row) {
  return {
    id: row.Id,
    etag: row['odata.etag'] || '',
    projectUUID: row.ProjectUUID || '',
    email: (row.UserEmail || '').toLowerCase(),
    displayName: row.UserDisplayName || '',
    fte: parseFloat(row.AllocationPercent) || 0,
    startDate: row.StartDate || '',
    endDate: row.EndDate || '',
    raw: row,
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate a list of allocation periods for a person on a single project.
 *
 * @param {Array<{ startDate: string, endDate: string, percent: number|string }>} periods
 * @param {{ start: string|null, end: string|null }|null} [projectWindow]
 *   The project's effective window from getProjectWindow(). null = unknown (skips window warnings).
 * @returns {{ errors: Array<{ index: number, message: string }>, warnings: Array<{ index: number, message: string }> }}
 */
export function validatePeriods(periods, projectWindow) {
  const errors = []
  const warnings = []

  for (let i = 0; i < periods.length; i++) {
    const p = periods[i]
    const pct = parseFloat(p.percent)

    // Percent validation
    if (p.percent === '' || p.percent === null || p.percent === undefined) {
      errors.push({ index: i, message: 'Allocation percent is required.' })
    } else if (isNaN(pct) || pct < ALLOCATION_MIN_PERCENT) {
      errors.push({ index: i, message: `Allocation must be at least ${ALLOCATION_MIN_PERCENT}%.` })
    } else if (pct > ALLOCATION_MAX_PERCENT) {
      errors.push({ index: i, message: `Allocation cannot exceed ${ALLOCATION_MAX_PERCENT}%.` })
    }

    // Start must be before end when both are set
    if (p.startDate && p.endDate && p.startDate > p.endDate) {
      errors.push({ index: i, message: 'Start date must be before or equal to end date.' })
    }

    // Window warnings (partly or fully outside the project window)
    if (projectWindow) {
      const { start: wStart, end: wEnd } = projectWindow
      if (wEnd && p.startDate && p.startDate > wEnd) {
        warnings.push({ index: i, message: 'Period starts after the project ends.' })
      } else if (wStart && p.endDate && p.endDate < wStart) {
        warnings.push({ index: i, message: 'Period ends before the project starts.' })
      } else if (wStart && p.startDate && p.startDate < wStart) {
        warnings.push({ index: i, message: 'Period starts before the project start date.' })
      } else if (wEnd && p.endDate && p.endDate > wEnd) {
        warnings.push({ index: i, message: 'Period ends after the project end date.' })
      }
    }
  }

  // Overlap detection (open bounds treated as infinity)
  for (let i = 0; i < periods.length; i++) {
    for (let j = i + 1; j < periods.length; j++) {
      const a = periods[i]
      const b = periods[j]
      const aStart = a.startDate || null
      const aEnd = a.endDate || null
      const bStart = b.startDate || null
      const bEnd = b.endDate || null

      // Two periods overlap when: NOT (aEnd < bStart OR bEnd < aStart)
      // With null bounds treated as infinity in the respective direction.
      const aEndBeforeBStart = aEnd !== null && bStart !== null && aEnd < bStart
      const bEndBeforeAStart = bEnd !== null && aStart !== null && bEnd < aStart
      if (!aEndBeforeBStart && !bEndBeforeAStart) {
        errors.push({ index: i, message: `Period ${i + 1} overlaps with period ${j + 1}.` })
      }
    }
  }

  return { errors, warnings }
}

// ---------------------------------------------------------------------------
// Payload building
// ---------------------------------------------------------------------------

/**
 * Build a SharePoint list payload for creating or updating an allocation row.
 *
 * Date-key rule: `StartDate` and `EndDate` keys are included only when
 *   - the new period value is non-empty, OR
 *   - the stored row already has a non-empty value for that key.
 * This keeps open periods saveable before the SP columns exist on a live site.
 *
 * @param {object} params
 * @param {string} params.projectUUID
 * @param {{ email: string, displayName: string }} params.person
 * @param {{ startDate?: string, endDate?: string, percent: number }} params.period
 *   percent is in percent units (5-100); stored as a 0-1 fraction string.
 * @param {{ email: string, displayName: string }} params.actor - acting user
 * @param {object|null} params.existingRow - raw stored row for the date-key rule; null for creates
 * @returns {object} list payload ready for createItem / updateItem
 */
export function buildAllocationPayload({ projectUUID, person, period, actor, existingRow }) {
  const payload = {
    Title: `${projectUUID}_${person.email.toLowerCase()}`,
    ProjectUUID: projectUUID,
    UserEmail: person.email.toLowerCase(),
    UserDisplayName: person.displayName,
    AllocationPercent: String(parseFloat(period.percent) / 100),
    UpdatedBy: JSON.stringify({ email: actor.email, displayName: actor.displayName }),
    UpdatedByEmail: actor.email.toLowerCase(),
  }

  const storedStart = (existingRow && existingRow.StartDate) || ''
  const storedEnd   = (existingRow && existingRow.EndDate)   || ''
  const newStart    = period.startDate || ''
  const newEnd      = period.endDate   || ''

  if (newStart || storedStart) payload.StartDate = newStart
  if (newEnd   || storedEnd)   payload.EndDate   = newEnd

  return payload
}

// ---------------------------------------------------------------------------
// Save periods (diff + create/update/delete)
// ---------------------------------------------------------------------------

/**
 * Persist the full set of allocation periods for one person on one project.
 *
 * Diff logic:
 *   - Existing rows whose `id` is absent from `periods` -> deleted.
 *   - `periods` items with an `id` -> updated (must supply correct etag via existingRows).
 *   - `periods` items without an `id` -> created.
 *
 * Uses Promise.allSettled so partial failures are reported, not thrown.
 * Callers should inspect `failures` and show appropriate UX (e.g. Toast.warning).
 *
 * @param {object} params
 * @param {object} params.siteApi - SiteApi instance
 * @param {string} params.projectUUID
 * @param {{ email: string, displayName: string }} params.person
 * @param {Array<{ id?: number, startDate?: string, endDate?: string, percent: number }>} params.periods
 * @param {Array<{ id: number, etag: string, raw: object }>} params.existingRows - normalized rows
 * @param {{ email: string, displayName: string }} params.actor
 * @returns {Promise<{ created: number, updated: number, deleted: number, failures: Array }>}
 */
export async function savePersonProjectPeriods({ siteApi, projectUUID, person, periods, existingRows, actor }) {
  const listApi = siteApi.list(LIST_ALLOCATIONS)
  let created = 0, updated = 0, deleted = 0
  const failures = []

  const periodIds = new Set(periods.map(p => p.id).filter(id => id != null))
  const toDelete = existingRows.filter(r => !periodIds.has(r.id))
  const toCreate = periods.filter(p => p.id == null)
  const toUpdate = periods.filter(p => p.id != null)

  await Promise.allSettled([
    ...toDelete.map(row =>
      listApi.deleteItem(row.id, row.etag)
        .then(() => { deleted++ })
        .catch(err => {
          console.error('[savePersonProjectPeriods] deleteItem failed', { row, err })
          failures.push({ row, err })
        })
    ),
    ...toUpdate.map(period => {
      const existing = existingRows.find(r => r.id === period.id)
      const payload = buildAllocationPayload({ projectUUID, person, period, actor, existingRow: existing?.raw ?? null })
      return listApi.updateItem(period.id, payload, existing?.etag ?? '')
        .then(() => { updated++ })
        .catch(err => {
          console.error('[savePersonProjectPeriods] updateItem failed', { period, err })
          failures.push({ period, err })
        })
    }),
    ...toCreate.map(period => {
      const payload = buildAllocationPayload({ projectUUID, person, period, actor, existingRow: null })
      return listApi.createItem(payload)
        .then(() => { created++ })
        .catch(err => {
          console.error('[savePersonProjectPeriods] createItem failed', { period, err })
          failures.push({ period, err })
        })
    }),
  ])

  return { created, updated, deleted, failures }
}

// ---------------------------------------------------------------------------
// End allocations (person leaves a project team)
// ---------------------------------------------------------------------------

/**
 * Gracefully end all allocation periods for a person leaving a project team.
 *
 * Rules per row:
 *   - Period starts after today -> delete (it has not started yet).
 *   - Running period (endDate empty or >= today) -> update EndDate = today.
 *   - Past period (endDate before today) -> untouched (preserve history).
 *
 * @param {object} params
 * @param {object} params.siteApi - SiteApi instance
 * @param {Array<{ id: number, etag: string, startDate: string, endDate: string }>} params.rows
 *   Normalized allocation rows for the person + project.
 * @param {string} params.today - 'YYYY-MM-DD'
 * @param {{ email: string, displayName: string }} params.actor
 * @returns {Promise<Array>} failures array (each entry has { row, err })
 */
export async function endAllocationsForPerson({ siteApi, rows, today, actor }) {
  const listApi = siteApi.list(LIST_ALLOCATIONS)
  const failures = []

  await Promise.allSettled(rows.map(row => {
    const { startDate, endDate } = row

    if (startDate && startDate > today) {
      // Future period -> delete
      return listApi.deleteItem(row.id, row.etag)
        .catch(err => {
          console.error('[endAllocationsForPerson] deleteItem failed', { row, err })
          failures.push({ row, err })
        })
    }

    if (!endDate || endDate >= today) {
      // Running period -> cap at today
      const payload = {
        EndDate: today,
        UpdatedBy: JSON.stringify({ email: actor.email, displayName: actor.displayName }),
        UpdatedByEmail: actor.email.toLowerCase(),
      }
      return listApi.updateItem(row.id, payload, row.etag)
        .catch(err => {
          console.error('[endAllocationsForPerson] updateItem failed', { row, err })
          failures.push({ row, err })
        })
    }

    // Past period -> untouched
    return Promise.resolve()
  }))

  return failures
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * Format a 0-1 FTE fraction as a percent string (e.g. 0.5 -> '50%').
 * @param {number} fte
 * @returns {string}
 */
export function formatPercent(fte) {
  return `${Math.round(fte * 100)}%`
}

/**
 * Format a 0-1 FTE fraction as an FTE string (e.g. 0.5 -> '0.50 FTE').
 * Used for team-level aggregates where "FTE" is more meaningful than "%".
 * @param {number} fte
 * @returns {string}
 */
export function formatFte(fte) {
  return `${fte.toFixed(2)} FTE`
}

/**
 * Returns true when a project can receive new allocations.
 * A project is non-allocatable when it is Completed, Stopped, or already closed
 * (CloseDate is set). This is distinct from isProjectClosed in constants.js which
 * is used for display purposes; use this function wherever alloc-write gates live.
 *
 * @param {object} project - Projects list item
 * @returns {boolean}
 */
export function isAllocatableProject(project) {
  return !project.CloseDate && project.Status !== 'Completed' && project.Status !== 'Stopped'
}

/**
 * Format an ISO date as a short human-readable string (e.g. '2026-12-01' -> '1 Dec 2026').
 * @param {string} isoDate - 'YYYY-MM-DD'
 * @returns {string}
 */
export function formatDateShort(isoDate) {
  if (!isoDate) return ''
  const year = isoDate.slice(0, 4)
  const month = parseInt(isoDate.slice(5, 7), 10)
  const day = parseInt(isoDate.slice(8, 10), 10)
  return `${day} ${MONTH_SHORT[month - 1]} ${year}`
}

/**
 * Date range of a period in plain words. Open bounds follow the project window:
 * 'Whole project', 'From 1 Dec 2026', 'Until 10 Feb 2026', '1 Nov 2026 - 31 Dec 2026'.
 *
 * @param {{ startDate?: string, endDate?: string }} period
 * @returns {string}
 */
export function formatPeriodRange(period) {
  const start = period.startDate ? formatDateShort(period.startDate) : ''
  const end = period.endDate ? formatDateShort(period.endDate) : ''
  if (start && end) return `${start} - ${end}`
  if (start) return `From ${start}`
  if (end) return `Until ${end}`
  return 'Whole project'
}

/**
 * Percent plus date range on one line, e.g. '50%, from 1 Dec 2026' or '25%, whole project'.
 * Uses `fte` (0-1 fraction) for the percent display.
 *
 * @param {{ fte?: number, startDate?: string, endDate?: string }} period
 * @returns {string}
 */
export function formatPeriod(period) {
  const range = formatPeriodRange(period)
  return `${formatPercent(period.fte ?? 0)}, ${range.charAt(0).toLowerCase()}${range.slice(1)}`
}
