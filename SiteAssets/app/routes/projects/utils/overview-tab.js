import { View, Container, Text } from '../../../libs/nofbiz/nofbiz.base.js'
import { toImpactList } from '../../../utils/impacts.js'

/**
 * Isolated "Dates & Scope" row-section component.
 * Renders as 200px-label / 1fr-value rows with zebra wash background.
 * Isolated so a 2a/2b/2c treatment can swap in without touching the parent.
 *
 * @param {object} project
 * @returns {Container}
 */
function createDatesAndScopeSection(project) {
  function readOnlyRow(label, value) {
    const isEmpty = !value
    return new Container([
      new Text(label, { type: 'span', class: 'app-overview-row__label app-overline' }),
      new Text(isEmpty ? '—' : value, {
        type: 'span',
        class: isEmpty ? 'app-overview-row__value app-overview-row__value--empty' : 'app-overview-row__value'
      })
    ], { class: 'app-overview-row' })
  }

  const rows = [
    readOnlyRow('Role', project.Role),
    readOnlyRow('Start Date', project.StartDate),
    readOnlyRow('Expected End Date', project.ExpectedEndDate),
    project.CloseDate ? readOnlyRow('Close Date', project.CloseDate) : null,
    readOnlyRow('Product', project.Product),
    readOnlyRow('Umbrella', project.UmbrellaProgram),
  ].filter(Boolean)

  return new Container([
    new Container([
      new Text('Dates & Scope', { type: 'h3', class: 'app-section-card__heading' })
    ], { class: 'app-section-card__heading-row' }),
    new Container(rows, { class: 'app-overview-rows' })
  ], { class: 'app-form-section app-overview-section' })
}

/**
 * Isolated "Impact & Targets" row-section component (A5: multi-impact).
 * Reads impacts via toImpactList(); never reads legacy flat fields directly.
 * Single-impact: same visual layout as before.
 * Multi-impact: each impact gets a numbered label row and a divider.
 *
 * @param {object} project
 * @returns {Container}
 */
function createImpactAndTargetsSection(project) {
  function readOnlyRow(label, value) {
    const isEmpty = !value
    return new Container([
      new Text(label, { type: 'span', class: 'app-overview-row__label app-overline' }),
      new Text(isEmpty ? '—' : value, {
        type: 'span',
        class: isEmpty ? 'app-overview-row__value app-overview-row__value--empty' : 'app-overview-row__value'
      })
    ], { class: 'app-overview-row' })
  }

  function buildImpactRows(impact) {
    const targetValuesDisplay = (() => {
      const entries = Array.isArray(impact.targetValues) ? impact.targetValues : []
      if (entries.length === 0) return null
      return entries.map(e => (e.value || '') + ' ' + (e.type || '')).join(', ')
    })()
    return [
      readOnlyRow('Target Type', impact.targetType || null),
      readOnlyRow('Target Values', targetValuesDisplay),
      readOnlyRow('Target Scope', impact.targetScope || null),
      readOnlyRow('Achieved Value', impact.achievedValue || null),
      readOnlyRow('Achieved Date', impact.achievedDate || null),
      readOnlyRow('Validated', impact.validated === true ? 'Yes' : 'No'),
    ]
  }

  const impacts = toImpactList(project)

  const headingRow = new Container([
    new Text('Impact & Targets', { type: 'h3', class: 'app-section-card__heading' }),
    ...(impacts.length > 1
      ? [new Text(impacts.length + ' impacts', { type: 'span', class: 'app-overview-section__count' })]
      : []),
  ], { class: 'app-section-card__heading-row' })

  if (impacts.length === 0) {
    return new Container([
      headingRow,
      new Container([readOnlyRow('No impact data recorded.', null)], { class: 'app-overview-rows' })
    ], { class: 'app-form-section app-overview-section' })
  }

  if (impacts.length === 1) {
    return new Container([
      headingRow,
      new Container(buildImpactRows(impacts[0]), { class: 'app-overview-rows' })
    ], { class: 'app-form-section app-overview-section' })
  }

  // Multiple impacts: each with a label row and a divider between them
  const allRows = []
  impacts.forEach((impact, i) => {
    if (i > 0) {
      allRows.push(new Text('', { type: 'hr', class: 'app-overview-impact-divider' }))
    }
    allRows.push(
      new Container([
        new Text('Impact ' + (i + 1), { type: 'span', class: 'app-overview-impact-heading' })
      ], { class: 'app-overview-impact-label' })
    )
    allRows.push(...buildImpactRows(impact))
  })

  return new Container([
    headingRow,
    new Container(allRows, { class: 'app-overview-rows' })
  ], { class: 'app-form-section app-overview-section' })
}

/**
 * Creates the Overview tab for the project detail page.
 * Returns { view, refresh } so the caller can rebuild content after a save
 * without navigating away.
 *
 * @param {{ project: object, updates: object[] }} params
 * @returns {{ view: View, refresh: (freshProject: object) => void }}
 */
export function createOverviewTab({ project, updates }) {
  function buildContent(proj) {
    // Use UTC midnight for today so comparisons with parseDateOrNull results
    // (which also parse ISO strings as UTC midnight) have no time-of-day bias.
    // Without this, the end date itself could show -1 instead of 0.
    const todayStr = new Date().toISOString().split('T')[0]
    const today = new Date(todayStr + 'T00:00:00Z')
    const MS_PER_DAY = 86400000

    function parseDateOrNull(dateStr) {
      if (!dateStr) return null
      const d = new Date(dateStr)
      return isNaN(d.getTime()) ? null : d
    }

    const startDate = parseDateOrNull(proj.StartDate)
    const expectedEndDate = parseDateOrNull(proj.ExpectedEndDate)

    // Use the first impact that has an achievedDate for the deviation KPI.
    // With multiple impacts the KPI shows the first one's date; all per-impact
    // dates are visible in the Impact & Targets section.
    const impacts = toImpactList(proj)
    const firstImpactWithDate = impacts.find(imp => imp.achievedDate)
    const achievedDate = firstImpactWithDate ? parseDateOrNull(firstImpactWithDate.achievedDate) : null

    const daysSinceStart = startDate
      ? String(Math.floor((today - startDate) / MS_PER_DAY))
      : null

    const daysToEnd = expectedEndDate
      ? String(Math.floor((expectedEndDate - today) / MS_PER_DAY))
      : null

    const deviationDisplay = (() => {
      if (!achievedDate || !expectedEndDate) return null
      const deviationDays = Math.floor((achievedDate - expectedEndDate) / MS_PER_DAY)
      const totalPlannedDays = startDate
        ? Math.floor((expectedEndDate - startDate) / MS_PER_DAY)
        : 0
      const sign = deviationDays >= 0 ? '+' : ''
      if (totalPlannedDays > 0) {
        const pct = ((deviationDays / totalPlannedDays) * 100).toFixed(1)
        const pctSign = deviationDays >= 0 ? '+' : ''
        return `${sign}${deviationDays}d (${pctSign}${pct}%)`
      }
      return `${sign}${deviationDays}d`
    })()

    function kpiCard(label, value) {
      const isEmpty = !value
      return new Container([
        new Text(label, { type: 'span', class: 'app-kpi-card__label' }),
        new Text(isEmpty ? '—' : value, {
          type: 'span',
          class: isEmpty ? 'app-kpi-card__value app-kpi-card__value--empty' : 'app-kpi-card__value'
        })
      ], { class: 'app-kpi-card' })
    }

    const kpiGrid = new Container([
      kpiCard('Days Since Start', daysSinceStart),
      kpiCard('Days to End', daysToEnd),
      kpiCard('Achieved Deviation', deviationDisplay)
    ], { class: 'app-kpi-grid' })

    const hasClosureData = proj.NpsScore || proj.ReviewComments || proj.ClientFeedback || proj.Improvements

    function closureRow(label, value) {
      const isEmpty = !value
      return new Container([
        new Text(label, { type: 'span', class: 'app-overview-row__label app-overline' }),
        new Text(isEmpty ? '—' : value, {
          type: 'span',
          class: isEmpty ? 'app-overview-row__value app-overview-row__value--empty' : 'app-overview-row__value'
        })
      ], { class: 'app-overview-row' })
    }

    const closureSection = hasClosureData
      ? [new Container([
          new Container([
            new Text('Closure Data', { type: 'h3', class: 'app-section-card__heading' })
          ], { class: 'app-section-card__heading-row' }),
          new Container([
            closureRow('NPS Score', proj.NpsScore),
            closureRow('Review Comments', proj.ReviewComments),
            closureRow('Client Feedback', proj.ClientFeedback),
            closureRow('Improvements', proj.Improvements),
          ], { class: 'app-overview-rows' })
        ], { class: 'app-form-section app-overview-section' })]
      : []

    return [kpiGrid, createDatesAndScopeSection(proj), createImpactAndTargetsSection(proj), ...closureSection]
  }

  const wrapper = new Container(buildContent(project))

  return {
    view: new View([wrapper]),
    /** Rebuild overview content from a freshly-saved project (no page reload). */
    refresh(freshProject) {
      wrapper.children = buildContent(freshProject)
    },
  }
}
