/**
 * Capacity calculation utilities.
 *
 * Pure module: no SPARC imports. Runs under plain Node.js for unit testing.
 * All dates are ISO 'YYYY-MM-DD' strings compared lexicographically -- this
 * equals chronological order and avoids timezone bugs. `today` is always a
 * parameter, never read from new Date() inside these functions.
 *
 * Moved from routes/admin/utils/capacity-calc.js (Phase 1 Foundation).
 * Phase 2b: legacy getMonthWeeks/calcMonthCapacity removed (team-tab.js rewritten).
 */

import { PROJECT_STATUS_COMPLETED, PROJECT_STATUS_STOPPED } from './constants.js'

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]

// ---------------------------------------------------------------------------
// Low-level date helpers (UTC-safe, pure arithmetic where possible)
// ---------------------------------------------------------------------------

/**
 * Zero-pad a number to 2 digits and return an ISO date string.
 * @param {number} year
 * @param {number} month - 1-indexed
 * @param {number} day
 * @returns {string} 'YYYY-MM-DD'
 */
function padDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Returns the number of days in the given month (pure arithmetic, no Date()).
 * Handles leap years correctly.
 * @param {number} year
 * @param {number} month - 1-indexed (1=Jan, 12=Dec)
 * @returns {number} 28-31
 */
function lastDayOfMonth(year, month) {
  if (month === 2) {
    const leap = (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))
    return leap ? 29 : 28
  }
  return [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]
}

/**
 * Returns the ISO date string for the last day of the month that contains
 * `today`.
 * @param {string} today - 'YYYY-MM-DD'
 * @returns {string}
 */
function lastDayOfTodayMonth(today) {
  const year = parseInt(today.slice(0, 4), 10)
  const month = parseInt(today.slice(5, 7), 10)
  return padDate(year, month, lastDayOfMonth(year, month))
}

/**
 * Shift a (year, month) pair by n calendar months.
 * n may be positive or negative.
 * @param {number} year
 * @param {number} month - 1-indexed
 * @param {number} n - months to add (can be negative)
 * @returns {{ year: number, month: number }}
 */
function shiftMonths(year, month, n) {
  let m = (month - 1) + n
  let y = year + Math.floor(m / 12)
  m = ((m % 12) + 12) % 12   // handle negative modulo
  return { year: y, month: m + 1 }
}

/**
 * Returns the number of days between two ISO dates (to minus from).
 * Uses UTC arithmetic to avoid DST ambiguity.
 * @param {string} from - 'YYYY-MM-DD'
 * @param {string} to   - 'YYYY-MM-DD'
 * @returns {number}
 */
function dayDiff(from, to) {
  const d1 = new Date(from + 'T00:00:00Z')
  const d2 = new Date(to + 'T00:00:00Z')
  return Math.round((d2 - d1) / 86400000)
}

/**
 * Advance an ISO date string by n days (UTC-safe).
 * @param {string} isoDate - 'YYYY-MM-DD'
 * @param {number} n
 * @returns {string}
 */
function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * Returns the later of two possibly-null ISO date strings.
 * null is treated as -infinity (open start).
 * @param {string|null} a
 * @param {string|null} b
 * @returns {string|null}
 */
function maxDate(a, b) {
  if (a === null) return b
  if (b === null) return a
  return a >= b ? a : b
}

/**
 * Returns the earlier of two possibly-null ISO date strings.
 * null is treated as +infinity (open end).
 * @param {string|null} a
 * @param {string|null} b
 * @returns {string|null}
 */
function minDate(a, b) {
  if (a === null) return b
  if (b === null) return a
  return a <= b ? a : b
}

// ---------------------------------------------------------------------------
// Range presets
// ---------------------------------------------------------------------------

/**
 * Returns a date range for a named preset.
 *
 * Keys:
 *   'this-month'       -- first to last day of the current month
 *   'next-3-months'    -- first day of this month to last day of month+2
 *   'next-6-months'    -- first day of this month to last day of month+5
 *   'this-year'        -- Jan 1 to Dec 31 of the current year
 *   'last-3-months'    -- first day of month-2 to last day of this month
 *
 * @param {string} key
 * @param {string} today - 'YYYY-MM-DD'
 * @returns {{ from: string, to: string }}
 */
export function getRangePreset(key, today) {
  const year = parseInt(today.slice(0, 4), 10)
  const month = parseInt(today.slice(5, 7), 10)

  switch (key) {
    case 'this-month': {
      return {
        from: padDate(year, month, 1),
        to: padDate(year, month, lastDayOfMonth(year, month)),
      }
    }
    case 'next-3-months': {
      const to = shiftMonths(year, month, 2)
      return {
        from: padDate(year, month, 1),
        to: padDate(to.year, to.month, lastDayOfMonth(to.year, to.month)),
      }
    }
    case 'next-6-months': {
      const to = shiftMonths(year, month, 5)
      return {
        from: padDate(year, month, 1),
        to: padDate(to.year, to.month, lastDayOfMonth(to.year, to.month)),
      }
    }
    case 'this-year': {
      return {
        from: padDate(year, 1, 1),
        to: padDate(year, 12, 31),
      }
    }
    case 'last-3-months': {
      const from = shiftMonths(year, month, -2)
      return {
        from: padDate(from.year, from.month, 1),
        to: padDate(year, month, lastDayOfMonth(year, month)),
      }
    }
    default:
      return {
        from: padDate(year, month, 1),
        to: padDate(year, month, lastDayOfMonth(year, month)),
      }
  }
}

// ---------------------------------------------------------------------------
// Granularity
// ---------------------------------------------------------------------------

/**
 * Returns the default granularity for a date range.
 * 'week' when the range spans at most 92 days; 'month' otherwise.
 * @param {string} from - 'YYYY-MM-DD'
 * @param {string} to   - 'YYYY-MM-DD'
 * @returns {'week'|'month'}
 */
export function defaultGranularity(from, to) {
  const diff = dayDiff(from, to)
  return diff <= 92 ? 'week' : 'month'
}

// ---------------------------------------------------------------------------
// Bucket building
// ---------------------------------------------------------------------------

/**
 * Build an array of time buckets covering [from, to] inclusive.
 *
 * Week mode: standard month-quarter buckets (1-7, 8-14, 15-21, 22-end) that
 * overlap the range. Full buckets are returned (not clipped). Week labels are
 * "1-7 Nov"; sublabel is the year string when the range spans two calendar
 * years, otherwise ''.
 *
 * Month mode: each calendar month that overlaps the range. Labels are
 * "Nov 2026"; sublabel is always ''.
 *
 * @param {string} from        - 'YYYY-MM-DD'
 * @param {string} to          - 'YYYY-MM-DD'
 * @param {'week'|'month'} granularity
 * @returns {Array<{ start: string, end: string, label: string, sublabel: string, days: number }>}
 */
export function buildBuckets(from, to, granularity) {
  const buckets = []
  const fromYear = parseInt(from.slice(0, 4), 10)
  const fromMonth = parseInt(from.slice(5, 7), 10)
  const toYear = parseInt(to.slice(0, 4), 10)
  const toMonth = parseInt(to.slice(5, 7), 10)
  const spansMultipleYears = fromYear !== toYear

  if (granularity === 'week') {
    let y = fromYear, m = fromMonth
    while (y < toYear || (y === toYear && m <= toMonth)) {
      const abbr = MONTH_NAMES[m - 1]
      const lastDay = lastDayOfMonth(y, m)
      const weekDefs = [
        { start: padDate(y, m, 1),  end: padDate(y, m, 7),       label: `1-7 ${abbr}` },
        { start: padDate(y, m, 8),  end: padDate(y, m, 14),      label: `8-14 ${abbr}` },
        { start: padDate(y, m, 15), end: padDate(y, m, 21),      label: `15-21 ${abbr}` },
        { start: padDate(y, m, 22), end: padDate(y, m, lastDay), label: `22-${lastDay} ${abbr}` },
      ]
      for (const w of weekDefs) {
        if (w.start <= to && w.end >= from) {
          buckets.push({
            start: w.start,
            end: w.end,
            label: w.label,
            sublabel: spansMultipleYears ? String(y) : '',
            days: dayDiff(w.start, w.end) + 1,
          })
        }
      }
      m++
      if (m > 12) { m = 1; y++ }
    }
  } else {
    let y = fromYear, m = fromMonth
    while (y < toYear || (y === toYear && m <= toMonth)) {
      const lastDay = lastDayOfMonth(y, m)
      const monthStart = padDate(y, m, 1)
      const monthEnd = padDate(y, m, lastDay)
      if (monthStart <= to && monthEnd >= from) {
        buckets.push({
          start: monthStart,
          end: monthEnd,
          label: `${MONTH_NAMES[m - 1]} ${y}`,
          sublabel: '',
          days: lastDay,
        })
      }
      m++
      if (m > 12) { m = 1; y++ }
    }
  }

  return buckets
}

// ---------------------------------------------------------------------------
// Project window
// ---------------------------------------------------------------------------

/**
 * Returns the effective [start, end] display window for a project.
 * Null values are open-ended in that direction.
 *
 * End resolution (first matching rule):
 *   1. CloseDate set -> use CloseDate.
 *   2. Status is terminal (Completed or Stopped):
 *      a. ExpectedEndDate set -> use it.
 *      b. No ExpectedEndDate -> null (open-ended).
 *   3. Project still open:
 *      a. No ExpectedEndDate -> null (open-ended, no known end).
 *      b. ExpectedEndDate today or later -> use it.
 *      c. ExpectedEndDate before today (overdue) -> lastDayOfTodayMonth.
 *         Still consuming capacity, but end capped at the current month.
 *
 * @param {{ Status?: string, StartDate?: string, ExpectedEndDate?: string, CloseDate?: string }} project
 * @param {string} today - 'YYYY-MM-DD' real current date
 * @returns {{ start: string|null, end: string|null }}
 */
export function getProjectWindow(project, today) {
  const start = project.StartDate || null
  const closeDate = project.CloseDate || null
  const expectedEnd = project.ExpectedEndDate || null

  let end
  if (closeDate) {
    end = closeDate
  } else if (project.Status === PROJECT_STATUS_COMPLETED || project.Status === PROJECT_STATUS_STOPPED) {
    end = expectedEnd || null
  } else {
    if (!expectedEnd) {
      end = null
    } else {
      end = expectedEnd < today ? lastDayOfTodayMonth(today) : expectedEnd
    }
  }

  return { start, end }
}

// ---------------------------------------------------------------------------
// Allocation window
// ---------------------------------------------------------------------------

/**
 * Returns the effective date window for one allocation period on one project,
 * intersected with the project's own window.
 *
 * Returns null when the intersection is empty (the allocation falls completely
 * outside the project window).
 *
 * @param {{ startDate?: string, endDate?: string }} allocation - normalised allocation row
 * @param {object} project - project record
 * @param {string} today - 'YYYY-MM-DD'
 * @returns {{ start: string|null, end: string|null }|null}
 */
export function getAllocationWindow(allocation, project, today) {
  const projectWindow = getProjectWindow(project, today)

  const allocStart = allocation.startDate || null
  const allocEnd = allocation.endDate || null

  const start = maxDate(allocStart, projectWindow.start)
  const end = minDate(allocEnd, projectWindow.end)

  if (start !== null && end !== null && start > end) {
    return null
  }

  return { start, end }
}

// ---------------------------------------------------------------------------
// Over-allocation
// ---------------------------------------------------------------------------

/**
 * Returns true when the FTE value (after rounding to 2 decimals) exceeds 1.00.
 * Rounding guards against floating-point accumulation noise.
 * @param {number} fte
 * @returns {boolean}
 */
export function isOverAllocated(fte) {
  return parseFloat(fte.toFixed(2)) > 1
}

// ---------------------------------------------------------------------------
// calcCapacity -- day-level model
// ---------------------------------------------------------------------------

/**
 * Calculate capacity data across a set of people, allocations, and time buckets.
 *
 * Day-level model: a person's load on a given day equals the sum of fte of all
 * their counted allocation periods active that day. Bucket avg = mean daily load
 * over the bucket's days; peak = max daily load; committed/planned split by
 * plannedStatuses.
 *
 * @param {object} params
 * @param {Array<{ email: string, displayName: string, isP4P: boolean }>} params.people
 * @param {Array<object>} params.allocations - normalized allocation rows (from normalizeAllocation)
 * @param {Map<string, object>} params.projectsByUUID - UUID -> project record
 * @param {string} params.today - 'YYYY-MM-DD'
 * @param {Array<{ start: string, end: string, days: number }>} params.buckets
 * @param {string[]} params.statuses - statuses to include
 * @param {string[]} params.plannedStatuses - subset of statuses treated as planned
 * @returns {{
 *   people: Array,
 *   team: { buckets: Array, rangeAvg: number, capacity: number },
 *   projects: Array
 * }}
 */
export function calcCapacity({ people, allocations, projectsByUUID, today, buckets, statuses, plannedStatuses }) {
  const statusSet = new Set(statuses)
  const plannedSet = new Set(plannedStatuses)

  // Total calendar days across all buckets -- used for day-weighted range averages
  const totalDays = buckets.reduce((s, b) => s + b.days, 0)

  // Group allocations by lowercase email
  const allocsByEmail = new Map()
  for (const alloc of allocations) {
    const email = (alloc.email || '').toLowerCase()
    if (!allocsByEmail.has(email)) allocsByEmail.set(email, [])
    allocsByEmail.get(email).push(alloc)
  }

  // Per-person calculation
  const peopleResults = people.map(person => {
    const email = (person.email || '').toLowerCase()
    const personAllocs = allocsByEmail.get(email) || []

    // Resolve active periods: project must exist and have an included status
    const activePeriods = []
    for (const alloc of personAllocs) {
      const project = projectsByUUID.get(alloc.projectUUID)
      if (!project) continue
      if (!statusSet.has(project.Status)) continue
      const window = getAllocationWindow(alloc, project, today)
      if (!window) continue
      activePeriods.push({
        fte: alloc.fte,
        start: window.start,
        end: window.end,
        isPlanned: plannedSet.has(project.Status),
        projectUUID: alloc.projectUUID,
        project,
      })
    }

    // Per-bucket aggregates
    const bucketResults = buckets.map(bucket => {
      const days = bucket.days
      let totalLoad = 0, totalCommitted = 0, totalPlanned = 0, peakLoad = 0

      let dayStr = bucket.start
      for (let d = 0; d < days; d++) {
        let dayLoad = 0, dayCommitted = 0, dayPlanned = 0

        for (const period of activePeriods) {
          const inRange = (period.start === null || period.start <= dayStr) &&
                          (period.end === null || period.end >= dayStr)
          if (!inRange) continue
          dayLoad += period.fte
          if (period.isPlanned) dayPlanned += period.fte
          else dayCommitted += period.fte
        }

        totalLoad += dayLoad
        totalCommitted += dayCommitted
        totalPlanned += dayPlanned
        if (dayLoad > peakLoad) peakLoad = dayLoad

        dayStr = addDays(dayStr, 1)
      }

      return {
        avg: days > 0 ? totalLoad / days : 0,
        peak: peakLoad,
        committed: days > 0 ? totalCommitted / days : 0,
        planned: days > 0 ? totalPlanned / days : 0,
        over: isOverAllocated(peakLoad),
      }
    })

    const rangePeak = bucketResults.length > 0 ? Math.max(...bucketResults.map(b => b.peak)) : 0
    // Day-weighted mean: each bucket contributes proportional to its calendar days.
    const rangeAvg = totalDays > 0
      ? buckets.reduce((s, b, i) => s + bucketResults[i].avg * b.days, 0) / totalDays
      : 0

    // Per-project breakdown for this person
    const projectUUIDSet = new Set(activePeriods.map(p => p.projectUUID))
    const projectResults = []
    for (const uuid of projectUUIDSet) {
      const project = projectsByUUID.get(uuid)
      if (!project) continue
      const periodsForProject = activePeriods.filter(p => p.projectUUID === uuid)
      const isPlanned = plannedSet.has(project.Status)

      const projBuckets = buckets.map(bucket => {
        const days = bucket.days
        let total = 0
        let dayStr = bucket.start
        for (let d = 0; d < days; d++) {
          for (const period of periodsForProject) {
            const inRange = (period.start === null || period.start <= dayStr) &&
                            (period.end === null || period.end >= dayStr)
            if (inRange) total += period.fte
          }
          dayStr = addDays(dayStr, 1)
        }
        return { avg: days > 0 ? total / days : 0 }
      })

      const projRangeAvg = totalDays > 0
        ? buckets.reduce((s, b, i) => s + projBuckets[i].avg * b.days, 0) / totalDays
        : 0

      projectResults.push({
        uuid,
        title: project.Title,
        status: project.Status,
        planned: isPlanned,
        buckets: projBuckets,
        rangeAvg: projRangeAvg,
      })
    }

    return {
      email: person.email,
      displayName: person.displayName,
      isP4P: person.isP4P,
      buckets: bucketResults,
      rangeAvg,
      rangePeak,
      over: isOverAllocated(rangePeak),
      projects: projectResults,
    }
  })

  // Team aggregates
  const teamBuckets = buckets.map((_, i) => {
    let totalCommitted = 0, totalPlanned = 0, overCount = 0
    for (const person of peopleResults) {
      const b = person.buckets[i]
      if (!b) continue
      totalCommitted += b.committed
      totalPlanned += b.planned
      if (b.over) overCount++
    }
    return {
      avg: totalCommitted + totalPlanned,
      committed: totalCommitted,
      planned: totalPlanned,
      capacity: people.length,
      overCount,
    }
  })

  const teamRangeAvg = totalDays > 0
    ? buckets.reduce((s, b, i) => s + teamBuckets[i].avg * b.days, 0) / totalDays
    : 0

  // Project-level summary across all people
  const projSummaryMap = new Map()
  for (const person of peopleResults) {
    for (const proj of person.projects) {
      if (!projSummaryMap.has(proj.uuid)) {
        projSummaryMap.set(proj.uuid, {
          uuid: proj.uuid,
          title: proj.title,
          status: proj.status,
          planned: proj.planned,
          totalFte: 0,
          peopleCount: 0,
        })
      }
      const summary = projSummaryMap.get(proj.uuid)
      summary.totalFte += proj.rangeAvg
      summary.peopleCount++
    }
  }

  const projects = [...projSummaryMap.values()]
    .map(p => ({ uuid: p.uuid, title: p.title, status: p.status, planned: p.planned, rangeFte: p.totalFte, peopleCount: p.peopleCount }))
    .sort((a, b) => b.rangeFte - a.rangeFte)

  return {
    people: peopleResults,
    team: {
      buckets: teamBuckets,
      rangeAvg: teamRangeAvg,
      capacity: people.length,
    },
    projects,
  }
}

// ---------------------------------------------------------------------------
// pivotCapacityByProject -- re-pivot calcCapacity result by project
// ---------------------------------------------------------------------------

/**
 * Re-pivot a calcCapacity() result from people-centric to project-centric.
 *
 * Returns an array sorted by range FTE descending:
 *   {
 *     uuid:     string,
 *     title:    string,
 *     status:   string,
 *     planned:  boolean,
 *     buckets:  Array<{ avg: number }>,   -- sum of all people's FTE on this project
 *     rangeFte: number,                   -- sum of all people's rangeAvg on this project
 *     people:   Array<{
 *       email:       string,
 *       displayName: string,
 *       isP4P:       boolean,
 *       buckets:     Array<{ avg: number }>,  -- this person's FTE on this project
 *       rangeAvg:    number,
 *     }>
 *   }
 *
 * Does not re-compute day-level sums: reuses the per-project per-person
 * buckets already produced by calcCapacity.
 *
 * @param {{ people: Array, team: object, projects: Array }} result - from calcCapacity
 * @returns {Array}
 */
export function pivotCapacityByProject(result) {
  const projectMap = new Map()

  for (const person of result.people) {
    for (const proj of person.projects) {
      if (!projectMap.has(proj.uuid)) {
        projectMap.set(proj.uuid, {
          uuid: proj.uuid,
          title: proj.title,
          status: proj.status,
          planned: proj.planned,
          // buckets: start with this person's contribution; more people add their share below
          buckets: proj.buckets.map(b => ({ avg: b.avg })),
          rangeFte: proj.rangeAvg,
          people: [],
        })
      } else {
        const existing = projectMap.get(proj.uuid)
        for (let i = 0; i < existing.buckets.length; i++) {
          if (proj.buckets[i]) existing.buckets[i].avg += proj.buckets[i].avg
        }
        existing.rangeFte += proj.rangeAvg
      }
      projectMap.get(proj.uuid).people.push({
        email: person.email,
        displayName: person.displayName,
        isP4P: person.isP4P,
        buckets: proj.buckets.map(b => ({ avg: b.avg })),
        rangeAvg: proj.rangeAvg,
      })
    }
  }

  return [...projectMap.values()].sort((a, b) => b.rangeFte - a.rangeFte)
}

