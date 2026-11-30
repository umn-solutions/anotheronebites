/**
 * capacity-views.js -- Reusable SPARC building blocks for all capacity screens.
 *
 * Used by THREE screens:
 *   - Admin Capacity tab (team view)
 *   - Profile page (single person, unit='percent', rows=projects)   [Phase 3]
 *   - Project Capacity tab (rows=people on one project)              [Phase 3]
 *
 * Public API
 * ----------
 *
 * createCapacityFilterBar(opts) -> { view, getState() }
 *   opts: { today, statusOptions, initialStatuses, showPeopleFilter, onChange }
 *   state: { preset, from, to, granularity, statuses, peopleFilter, search }
 *
 * buildKpiTiles(tiles) -> Container
 *   tile: { label, value, detail, tone: 'default'|'danger'|'muted' }
 *
 * buildLoadMatrix(opts) -> Container
 *   opts: { buckets, rows, totalRow, unit, emptyText, onSortChange, initialSort }
 *   row: { key, label, sublabel, tags, onLabelClick, restricted, cells, avgFte,
 *           children, actions }
 *   cell: { fte, over, plannedShare, tooltip }
 *
 * buildTopProjectsList(projects, opts) -> Container
 *   project: { uuid, title, status, rangeFte, planned }
 *   opts: { limit, onProjectClick, maxFte }
 *
 * buildAvailabilityList(people, opts) -> Container
 *   person: { email, displayName, freePercent }
 *   opts: { limit, onPersonClick }
 */

import {
  Container, Text, Button, FormField, ComboBox, DateInput, TextInput,
} from '../libs/nofbiz/nofbiz.base.js'
import {
  getRangePreset, defaultGranularity, buildBuckets,
} from './capacity-calc.js'
import { formatPercent } from './allocations.js'
import { statusClass } from './project-card.js'
import { styleAfterRender, attrsAfterRender } from './dynamic-style.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RANGE_PRESETS = [
  { label: 'This month',     value: 'this-month' },
  { label: 'Next 3 months',  value: 'next-3-months' },
  { label: 'Next 6 months',  value: 'next-6-months' },
  { label: 'This year',      value: 'this-year' },
  { label: 'Last 3 months',  value: 'last-3-months' },
  { label: 'Custom',         value: 'custom' },
]

const PEOPLE_FILTER_OPTIONS = [
  { label: 'All',          value: 'all' },
  { label: 'P4P only',     value: 'p4p' },
  { label: 'Outside P4P',  value: 'outside' },
]

const SORT_OPTIONS = ['Name', 'Highest load', 'Most available']

/**
 * Builds an in-cell load bar cell for the matrix.
 * Structure: value text on top, 4px track with committed + planned fills.
 * Over-allocated: full-width danger fill, danger-coloured value.
 *
 * @param {object} cell - { fte, over, plannedShare, tooltip }
 * @param {Array} buckets - from buildBuckets (for tooltip fallback)
 * @param {number} ci - cell index
 * @param {boolean} isSubRowPlanned - true when the whole sub-row is Pipeline
 * @returns {Container}
 */
function buildBarCell(cell, buckets, ci, isSubRowPlanned, unit = 'percent') {
  const displayFte = cell.fte
  const isOver = cell.over
  const title = cell.tooltip || (buckets[ci] ? buckets[ci].label : '')

  // Planned vs committed split.
  // For normal rows: use cell.plannedShare. For sub-rows: use isSubRowPlanned flag.
  const rawPlanned = isSubRowPlanned ? displayFte : (cell.plannedShare || 0)
  const plannedFte = Math.max(0, Math.min(rawPlanned, displayFte))
  const committedFte = Math.max(0, displayFte - plannedFte)

  const valueText = displayFte > 0
    ? new Text(unit === 'fte' ? displayFte.toFixed(2) : formatPercent(displayFte), {
        type: 'span',
        class: 'app-cap-cell-value' + (isOver ? ' app-cap-cell-value--over' : ''),
      })
    : null

  let trackChildren
  if (isOver) {
    trackChildren = [new Container([], { class: 'app-cap-cell-fill app-cap-cell-fill--over' })]
  } else {
    const committedW = (Math.min(committedFte, 1) * 100).toFixed(1) + '%'
    const committedFill = styleAfterRender(
      new Container([], { class: 'app-cap-cell-fill app-cap-cell-fill--committed' }),
      { width: committedW }
    )
    trackChildren = [committedFill]
    if (plannedFte > 0) {
      const plannedW = (Math.min(plannedFte, 1) * 100).toFixed(1) + '%'
      const plannedFill = styleAfterRender(
        new Container([], { class: 'app-cap-cell-fill app-cap-cell-fill--planned' }),
        { width: plannedW }
      )
      trackChildren.push(plannedFill)
    }
  }

  // A zero cell stays blank: no number and no empty track, so free time reads as white space.
  const track = displayFte > 0 ? new Container(trackChildren, { class: 'app-cap-cell-track' }) : null
  return attrsAfterRender(new Container([valueText, track].filter(Boolean), { class: 'app-cap-heat-cell' }), { title })
}

/** Bar width as percentage string clamped to [0, 100]. */
function barWidth(fte, maxFte) {
  if (!maxFte || maxFte <= 0) return '0%'
  return Math.min(100, (fte / maxFte) * 100).toFixed(1) + '%'
}

// ---------------------------------------------------------------------------
// buildSegmentedControl
// ---------------------------------------------------------------------------

/**
 * Shared segmented control used for Weeks/Months and People/Projects toggles.
 *
 * @param {Array<{ label: string, value: string }>} options
 * @param {string} initialActiveValue
 * @param {function} onChange - called with the new value when selection changes
 * @returns {{ container: Container, getValue: () => string, setActive: (value: string) => void }}
 */
export function buildSegmentedControl(options, initialActiveValue, onChange) {
  let activeValue = initialActiveValue
  const container = new Container([], { class: 'app-cap-granularity' })

  function rebuild() {
    const btns = options.map(opt => {
      const isActive = activeValue === opt.value
      const btn = new Button(opt.label, {
        class: isActive
          ? 'app-cap-granularity-btn app-cap-granularity-btn--active'
          : 'app-cap-granularity-btn',
      })
      btn.setEventHandler('click', () => {
        if (activeValue !== opt.value) {
          activeValue = opt.value
          rebuild()
          onChange(opt.value)
        }
      })
      return btn
    })
    container.children = btns
  }

  rebuild()

  return {
    container,
    getValue: () => activeValue,
    setActive(value) {
      if (activeValue !== value) {
        activeValue = value
        rebuild()
      }
    },
  }
}

// ---------------------------------------------------------------------------
// createCapacityFilterBar
// ---------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {string} opts.today - 'YYYY-MM-DD'
 * @param {string[]} opts.statusOptions - all available status strings
 * @param {string[]} opts.initialStatuses - statuses pre-selected
 * @param {boolean} [opts.showPeopleFilter=false]
 * @param {function} opts.onChange - called with the current state whenever any control changes
 * @returns {{ view: Container, getState(): object }}
 */
export function createCapacityFilterBar({
  today,
  statusOptions = [],
  initialStatuses = [],
  showPeopleFilter = false,
  onChange,
}) {
  // ---- State ----
  let currentPreset = 'next-3-months'
  const initRange = getRangePreset(currentPreset, today)
  let currentFrom = initRange.from
  let currentTo = initRange.to
  let currentGranularity = defaultGranularity(currentFrom, currentTo)

  const statusDataset = statusOptions.map(s => ({ label: s, value: s }))
  const initialStatusOpts = initialStatuses
    .filter(s => statusOptions.includes(s))
    .map(s => ({ label: s, value: s }))

  const statusField = new FormField({ value: initialStatusOpts })
  const peopleFilterField = new FormField({ value: PEOPLE_FILTER_OPTIONS[0] })
  const searchField = new FormField({ value: '' })

  // From / To fields: rebuilt on each preset change (SPARC ignores FormField writes post-render)
  let fromField = new FormField({ value: currentFrom })
  let toField = new FormField({ value: currentTo })

  function notifyChange() {
    if (typeof onChange === 'function') onChange(getState())
  }

  function getState() {
    const statuses = Array.isArray(statusField.value)
      ? statusField.value.map(o => o.value)
      : []
    const pf = peopleFilterField.value
    const peopleFilter = (pf && pf.value) ? pf.value : (typeof pf === 'string' ? pf : 'all')
    return {
      preset: currentPreset,
      from: currentFrom,
      to: currentTo,
      granularity: currentGranularity,
      statuses,
      peopleFilter,
      search: searchField.value || '',
    }
  }

  // ---- Granularity buttons (via shared buildSegmentedControl) ----

  const granuControl = buildSegmentedControl(
    [{ label: 'Weeks', value: 'week' }, { label: 'Months', value: 'month' }],
    currentGranularity,
    (val) => { currentGranularity = val; notifyChange() }
  )
  const granuContainer = granuControl.container

  // ---- Custom date inputs wrapper ----

  const customDatesWrapper = new Container([], { class: 'app-cap-custom-dates' })

  function rebuildCustomDates() {
    fromField = new FormField({ value: currentFrom })
    toField = new FormField({ value: currentTo })

    fromField.subscribe(() => {
      if (fromField.value && fromField.value > '2000-01-01') {
        currentFrom = fromField.value
        currentGranularity = defaultGranularity(currentFrom, currentTo)
        granuControl.setActive(currentGranularity)
        notifyChange()
      }
    })

    toField.subscribe(() => {
      if (toField.value && toField.value > '2000-01-01') {
        currentTo = toField.value
        currentGranularity = defaultGranularity(currentFrom, currentTo)
        granuControl.setActive(currentGranularity)
        notifyChange()
      }
    })

    const fromInput = new DateInput(fromField)
    const toInput = new DateInput(toField)
    const sep = new Text('to', { type: 'span', class: 'app-cap-date-sep' })

    customDatesWrapper.children = currentPreset === 'custom'
      ? [fromInput, sep, toInput]
      : []
  }
  rebuildCustomDates()

  // ---- Preset ComboBox ----

  const presetField = new FormField({ value: RANGE_PRESETS[1] })
  const presetCombo = new ComboBox(presetField, RANGE_PRESETS, {
    allowFiltering: false,
  })

  presetField.subscribe(() => {
    const opt = presetField.value
    const val = opt && opt.value ? opt.value : 'next-3-months'
    currentPreset = val
    if (val !== 'custom') {
      const range = getRangePreset(val, today)
      currentFrom = range.from
      currentTo = range.to
      currentGranularity = defaultGranularity(currentFrom, currentTo)
      granuControl.setActive(currentGranularity)
    }
    rebuildCustomDates()
    notifyChange()
  })

  // ---- Status ComboBox ----

  const statusCombo = new ComboBox(statusField, statusDataset, {
    allowMultiple: true,
    allowFiltering: false,
    placeholder: 'Select statuses...',
  })
  statusField.subscribe(notifyChange)

  // ---- People filter ComboBox ----

  const peopleCombo = showPeopleFilter
    ? new ComboBox(peopleFilterField, PEOPLE_FILTER_OPTIONS, {
        allowFiltering: false,
      })
    : null
  if (peopleCombo) peopleFilterField.subscribe(notifyChange)

  // ---- Search TextInput ----

  const searchInput = new TextInput(searchField, { placeholder: 'Search people...' })
  // Debounce: 300ms
  let _debounce = null
  searchField.subscribe(() => {
    clearTimeout(_debounce)
    _debounce = setTimeout(notifyChange, 300)
  })

  // ---- Assemble filter bar ----

  const groups = [
    new Container([
      new Text('Range', { type: 'span', class: 'app-cap-filter-label' }),
      presetCombo,
    ], { class: 'app-cap-filter-group app-cap-filter-group--range' }),

    new Container([
      new Text('', { type: 'span', class: 'app-cap-filter-label' }),
      customDatesWrapper,
    ], { class: 'app-cap-filter-group' }),

    new Container([granuContainer], { class: 'app-cap-filter-group' }),

    new Container([
      new Text('Statuses', { type: 'span', class: 'app-cap-filter-label' }),
      statusCombo,
    ], { class: 'app-cap-filter-group app-cap-filter-group--status' }),
  ]

  if (peopleCombo) {
    groups.push(new Container([
      new Text('People', { type: 'span', class: 'app-cap-filter-label' }),
      peopleCombo,
    ], { class: 'app-cap-filter-group' }))
  }

  // Only show the people search when the people filter is visible (profile page hides both).
  if (showPeopleFilter) {
    groups.push(new Container([
      new Text('Search', { type: 'span', class: 'app-cap-filter-label' }),
      searchInput,
    ], { class: 'app-cap-filter-group' }))
  }

  const view = new Container(groups, { class: 'app-cap-filter-bar' })

  return { view, getState }
}

// ---------------------------------------------------------------------------
// buildKpiTiles
// ---------------------------------------------------------------------------

/**
 * @param {Array<{ label: string, value: string, detail?: string, tone?: 'default'|'danger'|'muted' }>} tiles
 * @returns {Container}
 */
export function buildKpiTiles(tiles) {
  const tileComponents = tiles.map(tile => {
    const toneClass = tile.tone === 'danger'
      ? ' app-cap-kpi-tile--danger'
      : tile.tone === 'muted' ? ' app-cap-kpi-tile--muted' : ''

    const children = [
      new Text(tile.label, { type: 'span', class: 'app-cap-kpi-label' }),
      new Text(tile.value, { type: 'span', class: 'app-cap-kpi-value' }),
    ]
    if (tile.detail) {
      children.push(new Text(tile.detail, { type: 'span', class: 'app-cap-kpi-detail' }))
    }

    return new Container(children, { class: 'app-cap-kpi-tile' + toneClass })
  })

  return new Container(tileComponents, { class: 'app-cap-kpi-row' })
}

// ---------------------------------------------------------------------------
// buildLoadMatrix
// ---------------------------------------------------------------------------

/**
 * Builds a temporal heatmap table.
 *
 * Row model:
 *   {
 *     key: string,
 *     label: string,
 *     sublabel?: string,
 *     tags?: [{ text: string, tone?: 'default'|'danger'|'info' }],
 *     onLabelClick?: () => void,
 *     restricted?: boolean,
 *     cells: [{ fte: number, over: boolean, plannedShare: number, tooltip?: string }],
 *     avgFte: number,
 *     children?: row[],       -- expandable sub-rows
 *     actions?: [{ label: string, onClick: () => void }]  -- rendered in name cell
 *   }
 *
 * totalRow: same shape, never flagged (shows FTE values).
 *
 * @param {object} opts
 * @param {Array} opts.buckets - from buildBuckets
 * @param {Array} opts.rows
 * @param {object} [opts.totalRow]
 * @param {'fte'|'percent'} [opts.unit='percent']
 * @param {string} [opts.emptyText='No data']
 * @param {string} [opts.initialSort='Name']
 * @param {function} [opts.onSortChange]  -- called with sort key string
 * @returns {Container}
 */
export function buildLoadMatrix({
  buckets = [],
  rows = [],
  totalRow = null,
  unit = 'percent',
  emptyText = 'No data for the selected range.',
  initialSort = 'Name',
  sortOptions = SORT_OPTIONS,
  onSortChange,
  childLabel = 'project',
  childLabelPlural = childLabel + 's',
}) {
  let currentSort = initialSort

  // ---- Expanded state per row key ----
  const expanded = new Set()

  // ---- Table re-render wrapper ----

  const tableWrapper = new Container([], {})

  function renderMatrix() {
    if (rows.length === 0) {
      tableWrapper.children = [
        new Container([
          new Text(emptyText, { type: 'p', class: 'app-cap-empty-text' }),
        ], { class: 'app-cap-empty' }),
      ]
      return
    }

    // ---- Sort rows ----

    const sorted = [...rows]
    if (currentSort === 'Highest load') {
      sorted.sort((a, b) => b.avgFte - a.avgFte)
    } else if (currentSort === 'Most available') {
      sorted.sort((a, b) => a.avgFte - b.avgFte)
    } else {
      sorted.sort((a, b) => (a.label || '').localeCompare(b.label || ''))
    }

    // ---- Build HTML table ----

    // We build the table as a SPARC Container wrapping a plain HTML table.
    // Using data-attributes for keyboard accessibility on cells.

    const tbody = []

    // --- Person rows ---
    for (const row of sorted) {
      const isExpanded = expanded.has(row.key)
      const hasChildren = row.children && row.children.length > 0
      const childCount = hasChildren ? row.children.length : 0

      // Check if any cell of this row is over-allocated (for meta line warning).
      const anyOver = row.cells.some(c => c.over)

      // Name cell: line 1 = name link; line 2 = tags + expand toggle + "Over allocated" + actions.
      // Expand toggle is now in the meta line, not before the name.
      const nameEl = row.onLabelClick
        ? new Button(row.label, {
            variant: 'ghost',
            class: 'app-cap-person-name app-cap-person-name--link',
            onClickHandler: row.onLabelClick,
          })
        : new Text(row.label, { type: 'span', class: 'app-cap-person-name' })

      const nameCellChildren = [new Container([nameEl], { class: 'app-cap-name-title' })]

      const metaChildren = []

      if (row.tags && row.tags.length > 0) {
        row.tags.forEach(tag => {
          const toneClass = tag.tone === 'danger' ? ' app-cap-tag--danger' : tag.tone === 'info' ? ' app-cap-tag--info' : ''
          metaChildren.push(new Text(tag.text, { type: 'span', class: 'app-cap-tag' + toneClass }))
        })
      }

      if (anyOver) {
        metaChildren.push(new Text('Over allocated', { type: 'span', class: 'app-cap-danger-text' }))
      }

      // Expand toggle in the meta line: "1 <childLabel>", "N <childLabelPlural>" or "Hide <childLabelPlural>"
      if (hasChildren) {
        const toggleLabel = isExpanded
          ? `Hide ${childLabelPlural}`
          : (childCount === 1 ? `1 ${childLabel}` : `${childCount} ${childLabelPlural}`)
        const toggleBtn = new Button(toggleLabel, {
          variant: 'ghost',
          class: 'app-cap-text-btn',
          onClickHandler: () => {
            if (expanded.has(row.key)) expanded.delete(row.key)
            else expanded.add(row.key)
            renderMatrix()
          },
        })
        metaChildren.push(toggleBtn)
      }

      if (row.actions && row.actions.length > 0) {
        const actionBtns = row.actions.map(action =>
          new Button(action.label, {
            variant: 'ghost',
            class: 'app-cap-text-btn',
            onClickHandler: action.onClick,
          })
        )
        metaChildren.push(new Container(actionBtns, { class: 'app-cap-row-actions' }))
      }
      if (metaChildren.length > 0) {
        nameCellChildren.push(new Container(metaChildren, { class: 'app-cap-name-meta' }))
      }

      const nameCellContainer = new Container(nameCellChildren, { class: 'app-cap-name-cell' })

      // Per-row unit override: project aggregate rows show FTE, person sub-rows show percent
      const rowUnit = row.unit || unit

      // In-cell bar cells
      const heatCells = row.cells.map((cell, ci) => buildBarCell(cell, buckets, ci, false, rowUnit))

      // Avg cell
      const avgCell = new Container(
        [new Text(rowUnit === 'fte' ? row.avgFte.toFixed(2) + ' FTE' : formatPercent(row.avgFte), { type: 'span' })],
        { class: 'app-cap-avg-cell' }
      )

      // Build a table row using SPARC Containers
      const tr = new Container(
        [nameCellContainer, ...heatCells, avgCell],
        { as: 'div', class: 'app-cap-matrix-tr' }
      )
      tbody.push(tr)

      // Sub-rows
      if (isExpanded && hasChildren) {
        for (const sub of row.children) {
          const subNameChildren = []

          if (sub.restricted) {
            subNameChildren.push(new Text('Restricted project', { type: 'span', class: 'app-cap-sub-title' }))
          } else {
            // Use a Button for clickable sub-titles (keyboard accessible).
            const subTitleEl = sub.onLabelClick
              ? new Button(sub.label, {
                  variant: 'ghost',
                  class: 'app-cap-sub-title app-cap-link',
                  onClickHandler: sub.onLabelClick,
                })
              : new Text(sub.label, { type: 'span', class: 'app-cap-sub-title' })
            subNameChildren.push(subTitleEl)

            if (sub.tags && sub.tags.length > 0) {
              sub.tags.forEach(tag => {
                const toneClass = tag.tone === 'danger' ? ' app-cap-tag--danger' : ''
                subNameChildren.push(new Text(tag.text, { type: 'span', class: 'app-cap-tag' + toneClass }))
              })
            }
          }

          // "Planned" mark only when no status tag already says so.
          if (sub.planned && !(sub.tags && sub.tags.length > 0)) {
            subNameChildren.push(new Text('Planned', { type: 'span', class: 'app-cap-sub-planned-mark' }))
          }

          if (sub.actions && sub.actions.length > 0) {
            const actionBtns = sub.actions.map(a =>
              new Button(a.label, { variant: 'ghost', class: 'app-cap-text-btn', onClickHandler: a.onClick })
            )
            subNameChildren.push(new Container(actionBtns, { class: 'app-cap-row-actions' }))
          }

          const subNameCell = new Container(subNameChildren, { class: 'app-cap-sub-name-cell' })

          // Sub-row bar cells: use sub.planned flag for the planned fill.
          const subHeatCells = sub.cells.map((cell, ci) =>
            buildBarCell(
              { fte: cell.fte, over: false, plannedShare: sub.planned ? cell.fte : 0, tooltip: buckets[ci] ? buckets[ci].label : '' },
              buckets, ci, false
            )
          )

          const subAvgCell = new Container(
            [new Text(formatPercent(sub.avgFte), { type: 'span' })],
            { class: 'app-cap-avg-cell' }
          )

          tbody.push(new Container(
            [subNameCell, ...subHeatCells, subAvgCell],
            { class: 'app-cap-matrix-tr app-cap-sub-row' }
          ))
        }
      }
    }

    // ---- Total row ----

    let totalRowEl = null
    if (totalRow) {
      // Team totals are FTE (unit shown once, in the row label, so cells stay narrow);
      // a single person's total (profile page) passes totalRow.unit = 'percent'.
      const totalInPercent = totalRow.unit === 'percent'
      const fmtTotal = (fte) => (totalInPercent ? formatPercent(fte) : fte.toFixed(2))
      const totalLabel = totalInPercent ? totalRow.label : `${totalRow.label} (FTE)`

      // Total row name cell: label text + optional "Over allocated" when % > 100.
      const totalNameMeta = []
      if (totalInPercent) {
        const anyTotalOver = totalRow.cells.some(c => c.fte > 1)
        if (anyTotalOver) {
          totalNameMeta.push(new Text('Over allocated', { type: 'span', class: 'app-cap-danger-text' }))
        }
      }
      const totalNameChildren = [new Text(totalLabel, { type: 'span', class: 'app-cap-person-name' })]
      if (totalNameMeta.length > 0) {
        totalNameChildren.push(new Container(totalNameMeta, { class: 'app-cap-name-meta' }))
      }
      const totalNameEl = new Container(totalNameChildren, { class: 'app-cap-name-cell' })

      // Total row cells: plain text values only, no bars.
      const totalHeatCells = totalRow.cells.map((cell) => {
        const isOver = totalInPercent && cell.fte > 1
        const valText = cell.fte > 0 ? fmtTotal(cell.fte) : ''
        return new Container(
          valText ? [new Text(valText, { type: 'span', class: isOver ? 'app-cap-cell-value--over' : '' })] : [],
          { class: 'app-cap-heat-cell' }
        )
      })
      const totalAvgCell = new Container(
        [new Text(fmtTotal(totalRow.avgFte), { type: 'span' })],
        { class: 'app-cap-avg-cell' }
      )
      totalRowEl = new Container(
        [totalNameEl, ...totalHeatCells, totalAvgCell],
        { class: 'app-cap-matrix-tr app-cap-total-row' }
      )
    }

    // ---- Header row ----

    const headerCells = [
      new Container([new Text('Name', { type: 'span' })], { class: 'app-cap-th app-cap-th-name' }),
      ...buckets.map((b, bi) => {
        // Date range on line 1 (CAP-8: no W1..W4). The year (set only when the range spans years)
        // is printed once: on the first bucket and where it changes, not under every column.
        const parts = [new Text(b.label, { type: 'span', class: 'app-cap-th-date' })]
        const yearChanged = bi === 0 || b.sublabel !== buckets[bi - 1].sublabel
        if (b.sublabel && yearChanged) parts.push(new Text(b.sublabel, { type: 'span', class: 'app-cap-th-year' }))
        return new Container(parts, { class: 'app-cap-th app-cap-th--bucket' })
      }),
      new Container([new Text('Avg', { type: 'span' })], { class: 'app-cap-th app-cap-th-avg' }),
    ]

    const headerRow = new Container(headerCells, { class: 'app-cap-matrix-header' })
    const bodyContainer = new Container(tbody, { class: 'app-cap-matrix-body' })

    const tableContent = [headerRow, bodyContainer]
    if (totalRowEl) tableContent.push(totalRowEl)

    tableWrapper.children = tableContent
  }

  renderMatrix()

  // ---- Sort bar ----
  // rebuildSortBar() is called by every click so the active class always reflects currentSort.

  const sortBar = new Container([], { class: 'app-cap-matrix-sort' })

  function rebuildSortBar(active) {
    const sortBtns = sortOptions.map(o => {
      const b = new Button(o, {
        class: o === active
          ? 'app-cap-granularity-btn app-cap-granularity-btn--active'
          : 'app-cap-granularity-btn',
      })
      b.setEventHandler('click', () => {
        currentSort = o
        rebuildSortBar(o)
        if (typeof onSortChange === 'function') onSortChange(o)
        renderMatrix()
      })
      return b
    })
    sortBar.children = [
      new Text('Sort', { type: 'span', class: 'app-cap-sort-label' }),
      new Container(sortBtns, { class: 'app-cap-granularity' }),
    ]
  }

  rebuildSortBar(currentSort)

  // ---- Wrapper: set --cap-cols CSS variable so the grid layout aligns correctly ----

  const colCount = buckets.length
  const matrixWrap = new Container(
    [sortBar, tableWrapper],
    { class: 'app-cap-matrix-wrap' }
  )

  // Column count drives the grid tracks in css/capacity.css (retries until mounted).
  return styleAfterRender(matrixWrap, { '--cap-cols': String(colCount) })
}

// ---------------------------------------------------------------------------
// buildTopProjectsList
// ---------------------------------------------------------------------------

/**
 * @param {Array<{ uuid: string, title: string, status: string, rangeFte: number, planned: boolean }>} projects
 * @param {object} opts
 * @param {number} [opts.limit=10]
 * @param {function} [opts.onProjectClick] - called with uuid
 * @param {number} [opts.maxFte] - override max for bar scale; defaults to max in list
 * @returns {Container}
 */
export function buildTopProjectsList(projects, { limit = 10, onProjectClick, maxFte, showStatus = true, detailFn } = {}) {
  const list = projects.slice(0, limit)
  if (list.length === 0) {
    return new Container(
      [new Text('No projects in the selected range.', { type: 'p', class: 'app-cap-empty-text' })],
      { class: 'app-cap-empty' }
    )
  }
  const scale = maxFte || Math.max(...list.map(p => p.rangeFte), 1)

  const items = list.map(proj => {
    const pct = barWidth(proj.rangeFte, scale)
    const isClickable = typeof onProjectClick === 'function'
    // Use Button for clickable names (keyboard accessible + ink link style).
    const nameEl = isClickable
      ? new Button(proj.title, {
          variant: 'ghost',
          class: 'app-cap-bar-name app-cap-bar-name--link app-cap-link',
          onClickHandler: () => onProjectClick(proj.uuid),
        })
      : new Text(proj.title, { type: 'span', class: 'app-cap-bar-name' })

    const detailText = typeof detailFn === 'function' ? detailFn(proj) : null
    const fteLabel = new Text(
      proj.rangeFte.toFixed(2) + ' FTE' + (detailText ? ' · ' + detailText : ''),
      { type: 'span', class: 'app-cap-bar-value' }
    )
    // Group name + status badge so they form the left side; FTE sits on the right.
    // This prevents the badge from floating in the middle of a space-between row.
    const labelRowChildren = (showStatus && proj.status)
      ? [new Container([nameEl, new Text(proj.status, { type: 'span', class: statusClass(proj.status) })], { class: 'app-cap-bar-label-left' }), fteLabel]
      : [nameEl, fteLabel]

    const fillClass = proj.planned ? 'app-cap-bar-fill app-cap-bar-fill--planned' : 'app-cap-bar-fill'
    const fill = styleAfterRender(new Container([], { class: fillClass }), { width: pct })

    return new Container([
      new Container(labelRowChildren, { class: 'app-cap-bar-label-row' }),
      new Container([fill], { class: 'app-cap-bar-track' }),
    ], { class: 'app-cap-bar-item' })
  })

  return new Container(items, { class: 'app-cap-bar-list' })
}

// ---------------------------------------------------------------------------
// buildAvailabilityList
// ---------------------------------------------------------------------------

/**
 * @param {Array<{ email: string, displayName: string, freePercent: number }>} people
 * @param {object} opts
 * @param {number} [opts.limit=8]
 * @param {function} [opts.onPersonClick] - called with email
 * @returns {Container}
 */
export function buildAvailabilityList(people, { limit = 8, onPersonClick } = {}) {
  const list = people.slice(0, limit)
  if (list.length === 0) {
    return new Container(
      [new Text('Everyone is fully allocated.', { type: 'p', class: 'app-cap-empty-text' })],
      { class: 'app-cap-empty' }
    )
  }

  const items = list.map(person => {
    const pct = Math.max(0, Math.min(100, person.freePercent))
    const pctStr = Math.round(pct) + '% free'
    const isClickable = typeof onPersonClick === 'function'
    const nameEl = isClickable
      ? new Button(person.displayName, {
          variant: 'ghost',
          class: 'app-cap-bar-name app-cap-bar-name--link app-cap-link',
          onClickHandler: () => onPersonClick(person.email),
        })
      : new Text(person.displayName, { type: 'span', class: 'app-cap-bar-name' })

    const valEl = new Text(pctStr, { type: 'span', class: 'app-cap-bar-value' })
    const fill = styleAfterRender(new Container([], { class: 'app-cap-bar-fill app-cap-bar-fill--free' }), { width: pct + '%' })

    return new Container([
      new Container([nameEl, valEl], { class: 'app-cap-bar-label-row' }),
      new Container([fill], { class: 'app-cap-bar-track' }),
    ], { class: 'app-cap-bar-item' })
  })

  return new Container(items, { class: 'app-cap-bar-list' })
}

// ---------------------------------------------------------------------------
// buildCrossMatrix
// ---------------------------------------------------------------------------

/**
 * People x projects cross-allocation matrix.
 * Rows = people with any allocation in range (Outside P4P tagged).
 * Columns = projects sorted by rangeFte descending.
 * Cell = person's avg percent on that project (blank when zero).
 * Last column = person's total across projects (percent, with "Over allocated" flag).
 * Bottom row = project totals in FTE.
 * First column is sticky; horizontal scroll inside wrapper.
 *
 * @param {object} opts
 * @param {Array} opts.projects - from pivotCapacityByProject(), sorted by rangeFte desc
 * @param {Array<{ email: string, displayName: string, isP4P: boolean }>} opts.people
 * @param {function} [opts.onProjectClick] - called with uuid
 * @param {function} [opts.onPersonClick]  - called with email
 * @returns {Container}
 */
export function buildCrossMatrix({ projects, people, onProjectClick, onPersonClick }) {
  // 5e: exclude projects with no allocation and people with no allocation in range
  const activeProjects = projects.filter(p => p.rangeFte > 0)

  // Build lookup: email -> { projectUUID -> rangeAvg } (only positive allocations)
  const personProjectMap = new Map()
  for (const proj of activeProjects) {
    for (const pp of proj.people) {
      if (pp.rangeAvg <= 0) continue
      if (!personProjectMap.has(pp.email)) personProjectMap.set(pp.email, new Map())
      personProjectMap.get(pp.email).set(proj.uuid, pp.rangeAvg)
    }
  }

  // Filter people to those with any allocation in active projects
  const activePeople = people.filter(p => personProjectMap.has(p.email))

  if (!activeProjects.length || !activePeople.length) {
    return new Container(
      [new Text('No cross-team data for the selected range.', { type: 'p', class: 'app-cap-empty-text' })],
      { class: 'app-cap-empty' }
    )
  }

  // Sort people by their total allocation desc
  const sortedPeople = [...activePeople].sort((a, b) => {
    const aTotal = activeProjects.reduce((sum, p) => sum + (personProjectMap.get(a.email)?.get(p.uuid) || 0), 0)
    const bTotal = activeProjects.reduce((sum, p) => sum + (personProjectMap.get(b.email)?.get(p.uuid) || 0), 0)
    return bTotal - aTotal
  })

  // 5c: bar cell builder for data cells (reuses the same fill classes as buildBarCell)
  function buildCrossCell(rangeAvg, planned, tooltipText) {
    if (rangeAvg <= 0) return new Container([], { class: 'app-cross-td app-cross-td--empty' })
    const rawPlanned = planned ? rangeAvg : 0
    const committedFte = rangeAvg - rawPlanned
    const valueText = new Text(formatPercent(rangeAvg), { type: 'span', class: 'app-cross-cell-value' })
    const committedW = (Math.min(committedFte, 1) * 100).toFixed(1) + '%'
    const committedFill = styleAfterRender(
      new Container([], { class: 'app-cap-cell-fill app-cap-cell-fill--committed' }),
      { width: committedW }
    )
    const trackChildren = [committedFill]
    if (rawPlanned > 0) {
      const plannedW = (Math.min(rawPlanned, 1) * 100).toFixed(1) + '%'
      trackChildren.push(styleAfterRender(
        new Container([], { class: 'app-cap-cell-fill app-cap-cell-fill--planned' }),
        { width: plannedW }
      ))
    }
    const track = new Container(trackChildren, { class: 'app-cap-cell-track' })
    return attrsAfterRender(new Container([valueText, track], { class: 'app-cross-td app-cross-td--value' }), { title: tooltipText })
  }

  // Header row
  const headerCells = [
    new Container([], { class: 'app-cross-th app-cross-th--name' }),  // sticky corner
    ...activeProjects.map(proj => {
      const isClickable = typeof onProjectClick === 'function'
      // 5g: explicit aria-label prevents screen readers announcing duplicate button content
      const nameEl = isClickable
        ? new Button(proj.title, {
            variant: 'ghost',
            class: 'app-cross-th-link app-cap-link',
            'aria-label': proj.title,
            onClickHandler: () => onProjectClick(proj.uuid),
          })
        : new Text(proj.title, { type: 'span', class: 'app-cross-th-link' })
      return new Container([nameEl], { class: 'app-cross-th app-cross-th--project' })
    }),
    new Container([new Text('Total', { type: 'span' })], { class: 'app-cross-th app-cross-th--total' }),
  ]
  const headerRow = new Container(headerCells, { class: 'app-cross-matrix-header' })

  // Person rows
  const bodyRows = sortedPeople.map(person => {
    const cells = []
    let personTotal = 0

    // Sticky name cell
    const isClickable = typeof onPersonClick === 'function'
    const nameEl = isClickable
      ? new Button(person.displayName, {
          variant: 'ghost',
          class: 'app-cross-name-link app-cap-link',
          onClickHandler: () => onPersonClick(person.email),
        })
      : new Text(person.displayName, { type: 'span', class: 'app-cross-name-text' })
    const tags = !person.isP4P
      ? [new Text('Outside P4P', { type: 'span', class: 'app-cap-tag' })]
      : []
    cells.push(new Container([nameEl, ...tags], { class: 'app-cross-td app-cross-td--name' }))

    for (const proj of activeProjects) {
      const rangeAvg = personProjectMap.get(person.email)?.get(proj.uuid) || 0
      personTotal += rangeAvg
      // 5d: title attribute on each cell for hover/accessibility
      const tooltipText = `${person.displayName} on ${proj.title}: ${formatPercent(rangeAvg)}`
      cells.push(buildCrossCell(rangeAvg, proj.planned, tooltipText))
    }

    // Total cell
    const isOver = parseFloat(personTotal.toFixed(2)) > 1
    const totalText = personTotal > 0 ? formatPercent(personTotal) : ''
    const totalChildren = []
    if (totalText) totalChildren.push(new Text(totalText, { type: 'span', class: 'app-cross-cell-value' + (isOver ? ' app-cap-cell-value--over' : '') }))
    if (isOver) totalChildren.push(new Text('Over allocated', { type: 'span', class: 'app-cap-danger-text' }))
    cells.push(new Container(totalChildren, { class: 'app-cross-td app-cross-td--total' + (isOver ? ' app-cross-td--over' : '') }))

    return new Container(cells, { class: 'app-cross-matrix-tr' })
  })

  // Project totals row (bottom)
  const totalRowCells = [
    new Container([new Text('Total', { type: 'span', class: 'app-cap-sort-label' })], { class: 'app-cross-td app-cross-td--name' }),
    ...activeProjects.map(proj => {
      const val = proj.rangeFte.toFixed(2) + ' FTE'
      return new Container(
        [new Text(val, { type: 'span', class: 'app-cross-cell-value' })],
        { class: 'app-cross-td' }
      )
    }),
    new Container([], { class: 'app-cross-td app-cross-td--total' }),
  ]
  const totalRow = new Container(totalRowCells, { class: 'app-cross-matrix-tr app-cross-total-row' })

  const bodyContainer = new Container([...bodyRows, totalRow], { class: 'app-cross-matrix-body' })
  const tableContainer = new Container([headerRow, bodyContainer], { class: 'app-cross-matrix-table' })
  const wrap = styleAfterRender(
    new Container([tableContainer], { class: 'app-cross-matrix-wrap' }),
    { '--cross-cols': String(activeProjects.length) }
  )
  return wrap
}
