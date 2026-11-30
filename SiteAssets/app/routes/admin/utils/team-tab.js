/**
 * Admin Capacity tab.
 *
 * Replaces the old Capacity Tracker gantt with a full demand/capacity dashboard:
 *   1. Filter bar (range, granularity, statuses, people, search)
 *   2. KPI tiles
 *   3. Demand vs capacity chart (d3)
 *   4. People load matrix (heatmap)
 *   5. Top projects by allocated FTE
 *   6. Most available people
 *
 * Fixes: CAP-3 (everyone with allocations shows), CAP-4 (admin edits),
 *        CAP-8 (date labels, no W1-W4).
 *
 * @param {object} params
 * @param {object} params.siteApi
 * @param {Array<{ email: string, displayName: string }>} params.p4pMembers
 * @param {function} [params.onEditAllocation]  called with { projectUUID, person, existingRows } -- optional until phase 3b
 * @param {function} [params.onAddAllocation]   called with { email, displayName, allocations } (the person's normalized rows)
 * @returns {{ view: View, onActivate: function, reload: function }}
 */

import {
  View, Container, Text, Button, Toast,
} from '../../../libs/nofbiz/nofbiz.base.js'
import {
  LIST_ALLOCATIONS, LIST_PROJECTS,
  CAPACITY_DEFAULT_STATUSES, CAPACITY_PLANNED_STATUSES,
} from '../../../utils/constants.js'
import { loadDefinitions } from '../../../utils/definitions.js'
import { normalizeAllocation, formatPercent } from '../../../utils/allocations.js'
import {
  buildBuckets, defaultGranularity, getRangePreset, calcCapacity, isOverAllocated,
  pivotCapacityByProject,
} from '../../../utils/capacity-calc.js'
import { statusClass } from '../../../utils/project-card.js'
import { Router } from '../../../libs/nofbiz/nofbiz.base.js'
import {
  createCapacityFilterBar, buildKpiTiles, buildLoadMatrix,
  buildTopProjectsList, buildAvailabilityList, buildSegmentedControl,
} from '../../../utils/capacity-views.js'
import { createDemandChart } from '../../../utils/capacity-chart.js'

export function createTeamTab({ siteApi, p4pMembers, onEditAllocation, onAddAllocation, onAddPersonToProject }) {
  // ---- Empty state ----

  if (!p4pMembers || p4pMembers.length === 0) {
    return {
      view: new View([
        new Container([
          new Container([
            new Container([], { class: 'app-empty-state__sq app-empty-state__sq--1' }),
            new Container([], { class: 'app-empty-state__sq app-empty-state__sq--2' }),
            new Container([], { class: 'app-empty-state__sq app-empty-state__sq--3' }),
          ], { class: 'app-empty-state__icon' }),
          new Text('No team members', { type: 'h3', class: 'app-empty-state__heading' }),
          new Text('No members are registered in the P4P scope. Add members in the Scopes tab.', {
            type: 'p', class: 'app-empty-state__desc',
          }),
        ], { class: 'app-empty-state' }),
      ]),
      onActivate: () => {},
      reload: () => {},
    }
  }

  // ---- Snapshot today ----

  const now = new Date()
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  // ---- Placeholder View: shown until first onActivate triggers _load() ----

  const placeholder = new Container([
    new Text('Loading capacity data...', { type: 'p', class: 'app-cap-empty-text' }),
  ], { class: 'app-cap-empty' })

  const view = new View([placeholder])

  // State shared between _load closure and the returned callbacks.
  let _demandChart = null
  let _rebuildDashboard = null
  let _refreshData = null
  let _lastState = null
  let _busy = false
  let _ready = false

  async function _load() {
    if (_busy) return
    _busy = true

    // ---- Data loading ----

    let allAllocations, allProjects, defs
    try {
      ;[allAllocations, allProjects, defs] = await Promise.all([
        siteApi.list(LIST_ALLOCATIONS).getItems(),
        siteApi.list(LIST_PROJECTS).getItems(
          undefined,
          { viewFields: ['UUID', 'Title', 'Status', 'StartDate', 'ExpectedEndDate', 'CloseDate'] }
        ),
        loadDefinitions(siteApi),
      ])
    } catch (err) {
      console.error('[TeamTab] failed to load data', err)
      Toast.error('Could not load Capacity data. Please reload.')
      view.children = [new Text('Could not load team data. Please reload.', { type: 'p', class: 'app-error-text' })]
      _busy = false
      return
    }

  // `let`: refreshData() swaps in fresh rows after an allocation save; every
  // closure below reads the current binding.
  let normalizedAllocs = allAllocations.map(normalizeAllocation)
  let projectsByUUID = new Map(allProjects.map(p => [p.UUID, p]))

  // ---- Build people list: P4P + anyone with allocations outside P4P ----

  const p4pEmailSet = new Set(p4pMembers.map(m => m.email.toLowerCase()))

  function buildPeopleList(filterKey, searchText) {
    const lowerSearch = (searchText || '').toLowerCase().trim()

    // Start with P4P members (always included)
    const people = p4pMembers.map(m => ({
      email: m.email.toLowerCase(),
      displayName: m.displayName,
      isP4P: true,
    }))

    // Add anyone with allocations but outside P4P
    const seenEmails = new Set(people.map(p => p.email))
    for (const alloc of normalizedAllocs) {
      const email = alloc.email.toLowerCase()
      if (!email || seenEmails.has(email)) continue
      seenEmails.add(email)
      people.push({
        email,
        displayName: alloc.displayName || email,
        isP4P: false,
      })
    }

    // Apply people filter
    const filtered = filterKey === 'p4p'
      ? people.filter(p => p.isP4P)
      : filterKey === 'outside'
      ? people.filter(p => !p.isP4P)
      : people

    // Apply search
    if (!lowerSearch) return filtered
    return filtered.filter(p =>
      p.displayName.toLowerCase().includes(lowerSearch) ||
      p.email.toLowerCase().includes(lowerSearch)
    )
  }

  // ---- Active definitions statuses ----

  const activeStatuses = defs.get('ProjectStatuses') || []

  // ---- Filter bar ----
  // (_lastState is the outer variable declared above _load -- do not shadow it,
  // reload() reads it.)

  const { view: filterBarView, getState } = createCapacityFilterBar({
    today: todayStr,
    statusOptions: activeStatuses,
    initialStatuses: CAPACITY_DEFAULT_STATUSES,
    showPeopleFilter: true,
    onChange: (state) => {
      _lastState = state
      rebuildDashboard(state)
    },
  })

  // ---- Demand chart ----

  const demandChart = createDemandChart({ unit: 'fte', ariaLabel: 'Team demand vs capacity chart' })

  const chartSection = new Container([
    new Text('Demand vs Capacity', { type: 'h3', class: 'app-cap-chart-title' }),
    new Container([
      new Container([new Container([], { class: 'app-cap-legend-swatch app-cap-legend-swatch--committed' }), new Text('Committed', { type: 'span' })], { class: 'app-cap-legend-item' }),
      new Container([new Container([], { class: 'app-cap-legend-swatch app-cap-legend-swatch--planned' }), new Text('Planned (Pipeline)', { type: 'span' })], { class: 'app-cap-legend-item' }),
      new Container([new Container([], { class: 'app-cap-legend-swatch app-cap-legend-swatch--capacity' }), new Text('Capacity', { type: 'span' })], { class: 'app-cap-legend-item' }),
    ], { class: 'app-cap-chart-legend' }),
    demandChart.view,
  ], { class: 'app-cap-chart-wrap' })

  // ---- Dashboard containers ----

  const kpiContainer = new Container([], {})
  const matrixContainer = new Container([], {})
  const listsContainer = new Container([], {})

  // ---- People | Projects toggle ----
  // Persists across filter-driven rebuilds.

  let matrixMode = 'people'
  const modeControl = buildSegmentedControl(
    [{ label: 'People', value: 'people' }, { label: 'Projects', value: 'projects' }],
    matrixMode,
    (val) => {
      matrixMode = val
      rebuildDashboard(_lastState || getState())
    }
  )

  // ---- rebuildDashboard ----

  function rebuildDashboard(state) {
    const { from, to, granularity, statuses, plannedStatuses: _ps, peopleFilter, search } = {
      ...state,
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    }

    if (!statuses || statuses.length === 0) {
      kpiContainer.children = []
      matrixContainer.children = [
        new Container([
          new Text('No statuses selected. Use the filter above to choose project statuses to include.', {
            type: 'p', class: 'app-cap-empty-text',
          }),
        ], { class: 'app-cap-empty' }),
      ]
      listsContainer.children = []
      demandChart.update({ buckets: [], points: [] })
      return
    }

    const buckets = buildBuckets(from, to, granularity)
    const people = buildPeopleList(state.peopleFilter, state.search)

    const result = calcCapacity({
      people,
      allocations: normalizedAllocs,
      projectsByUUID,
      today: todayStr,
      buckets,
      statuses,
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    })

    // ---- KPI tiles ----

    const totalPeople = people.length
    const teamCapacityFTE = result.team.capacity
    const teamAvgFTE = result.team.rangeAvg
    const teamAvgPct = teamCapacityFTE > 0 ? Math.round((teamAvgFTE / teamCapacityFTE) * 100) : 0
    const committedAvg = result.team.buckets.length > 0
      ? result.team.buckets.reduce((s, b) => s + b.committed, 0) / result.team.buckets.length
      : 0
    const plannedAvg = result.team.buckets.length > 0
      ? result.team.buckets.reduce((s, b) => s + b.planned, 0) / result.team.buckets.length
      : 0
    const overPeople = result.people.filter(p => p.over).length
    const freeAvgFTE = teamCapacityFTE - teamAvgFTE
    const under50People = result.people.filter(p => p.rangeAvg < 0.5).length

    kpiContainer.children = [buildKpiTiles([
      { label: 'People', value: String(totalPeople), detail: 'in view', tone: 'default' },
      { label: 'Team load', value: teamAvgPct + '%', detail: teamAvgFTE.toFixed(1) + ' of ' + teamCapacityFTE.toFixed(0) + ' FTE', tone: 'default' },
      { label: 'Allocated', value: committedAvg.toFixed(1) + ' FTE', detail: 'committed; +' + plannedAvg.toFixed(1) + ' planned', tone: 'default' },
      { label: 'Over allocated', value: String(overPeople), detail: overPeople === 1 ? 'person' : 'people', tone: overPeople > 0 ? 'danger' : 'default' },
      { label: 'Free capacity', value: freeAvgFTE.toFixed(1) + ' FTE', detail: 'avg unallocated', tone: 'muted' },
      { label: 'Under 50%', value: String(under50People), detail: 'people below half capacity', tone: 'muted' },
    ])]

    // ---- Demand chart ----

    demandChart.update({
      buckets,
      points: result.team.buckets.map(b => ({
        committed: b.committed,
        planned: b.planned,
        capacity: b.capacity,
        overCount: b.overCount,
      })),
    })

    // ---- Load matrix rows ----

    const matrixRows = result.people.map(person => {
      const tags = []
      if (!person.isP4P) tags.push({ text: 'Outside P4P', tone: 'info' })

      // Sub-rows: projects
      const subRows = person.projects.map(proj => {
        const sub = {
          key: proj.uuid,
          label: proj.title,
          tags: [{ text: proj.status, tone: 'default' }],
          planned: proj.planned,
          cells: proj.buckets.map(b => ({
            fte: b.avg,
            over: false,
            plannedShare: proj.planned ? b.avg : 0,
          })),
          avgFte: proj.rangeAvg,
          actions: [],
        }

        // Navigate to project on title click
        sub.onLabelClick = () => Router.navigateTo('projects/detail', { query: { uuid: proj.uuid } })

        // Edit action (shown only when callback provided)
        if (typeof onEditAllocation === 'function') {
          const existingRows = normalizedAllocs.filter(
            a => a.projectUUID === proj.uuid && a.email === person.email
          )
          sub.actions = [{
            label: 'Edit',
            onClick: () => onEditAllocation({
              projectUUID: proj.uuid,
              person: { email: person.email, displayName: person.displayName },
              existingRows,
            }),
          }]
        }

        return sub
      })

      const row = {
        key: person.email,
        label: person.displayName,
        tags,
        onLabelClick: () => Router.navigateTo('profile', { query: { email: person.email } }),
        cells: person.buckets.map(b => ({
          fte: b.avg,
          over: b.over,
          plannedShare: b.planned,
          tooltip: b.over ? 'Over allocated' : undefined,
        })),
        avgFte: person.rangeAvg,
        children: subRows,
        actions: [],
      }

      // Add allocation action per person
      if (typeof onAddAllocation === 'function') {
        row.actions = [{
          label: 'Add allocation',
          // Pass the person's current rows so picking a project they are already on
          // opens the editor with those periods (no duplicate overlapping rows).
          onClick: () => onAddAllocation({
            email: person.email,
            displayName: person.displayName,
            allocations: normalizedAllocs.filter(a => a.email === person.email.toLowerCase()),
          }),
        }]
      }

      return row
    })

    // Total row
    const teamTotalRow = {
      label: 'Team Total',
      cells: result.team.buckets.map(b => ({
        fte: b.committed + b.planned,
        over: false,
        plannedShare: b.planned,
      })),
      avgFte: result.team.rangeAvg,
    }

    const matrixUnit = 'percent'

    // ---- Projects mode matrix (People | Projects toggle) ----

    let matrixBody
    if (matrixMode === 'projects') {
      // Item 3: exclude projects with 0 FTE in the range (e.g. completed with past allocations)
      const pivoted = pivotCapacityByProject(result).filter(p => p.rangeFte > 0)

      const projectMatrixRows = pivoted.map(proj => {
        const subRows = proj.people.map(pp => {
          const sub = {
            key: `${proj.uuid}:${pp.email}`,
            label: pp.displayName,
            tags: !pp.isP4P ? [{ text: 'Outside P4P', tone: 'info' }] : [],
            onLabelClick: () => Router.navigateTo('profile', { query: { email: pp.email } }),
            planned: proj.planned,
            cells: pp.buckets.map(b => ({ fte: b.avg, over: false, plannedShare: proj.planned ? b.avg : 0 })),
            avgFte: pp.rangeAvg,
            unit: 'percent',
            actions: [],
          }
          if (typeof onEditAllocation === 'function') {
            const existingRows = normalizedAllocs.filter(
              a => a.projectUUID === proj.uuid && a.email.toLowerCase() === pp.email.toLowerCase()
            )
            sub.actions = [{
              label: 'Edit',
              onClick: () => onEditAllocation({
                projectUUID: proj.uuid,
                person: { email: pp.email, displayName: pp.displayName },
                existingRows,
              }),
            }]
          }
          return sub
        })

        const row = {
          key: proj.uuid,
          label: proj.title,
          tags: [{ text: proj.status, tone: 'default' }],
          onLabelClick: () => Router.navigateTo('projects/detail', { query: { uuid: proj.uuid } }),
          planned: proj.planned,
          cells: proj.buckets.map(b => ({ fte: b.avg, over: false, plannedShare: proj.planned ? b.avg : 0 })),
          avgFte: proj.rangeFte,
          unit: 'fte',
          children: subRows,
          actions: [],
        }

        if (typeof onAddPersonToProject === 'function') {
          const allocsOnProject = normalizedAllocs.filter(a => a.projectUUID === proj.uuid)
          const p4pOpts = p4pMembers.map(m => ({
            label: m.displayName,
            value: { email: m.email, displayName: m.displayName },
          }))
          const extraEmails = new Set()
          const extraOpts = []
          for (const alloc of allocsOnProject) {
            const email = alloc.email.toLowerCase()
            if (!p4pEmailSet.has(email) && !extraEmails.has(email)) {
              extraEmails.add(email)
              extraOpts.push({
                label: alloc.displayName || email,
                value: { email: alloc.email, displayName: alloc.displayName || email },
              })
            }
          }
          row.actions = [{
            label: 'Add person',
            onClick: () => onAddPersonToProject({
              projectUUID: proj.uuid,
              options: [...p4pOpts, ...extraOpts],
              rowsForEmail: (email) => normalizedAllocs.filter(
                a => a.projectUUID === proj.uuid && a.email.toLowerCase() === email.toLowerCase()
              ),
            }),
          }]
        }
        return row
      })

      // Item 2: sub-rows in Projects mode are people, not projects
      matrixBody = buildLoadMatrix({
        buckets,
        rows: projectMatrixRows,
        totalRow: teamTotalRow,
        unit: 'fte',
        emptyText: 'No allocations for the selected range and filters.',
        sortOptions: ['Name', 'Highest load'],
        initialSort: 'Highest load',
        childLabel: 'person',
        childLabelPlural: 'people',
      })
    } else {
      matrixBody = buildLoadMatrix({
        buckets,
        rows: matrixRows,
        totalRow: teamTotalRow,
        unit: matrixUnit,
        emptyText: 'No allocations for the selected range and filters.',
      })
    }

    matrixContainer.children = [
      new Container([
        new Container([
          new Text('Team load', { type: 'h3', class: 'app-cap-section-heading' }),
          modeControl.container,
        ], { class: 'app-cap-section-heading-row' }),
        matrixBody,
      ], { class: 'app-cap-section' }),
    ]

    // ---- Top projects + availability lists ----

    const topProjects = result.projects.slice(0, 10)
    const topProjectsMaxFte = topProjects.length > 0 ? Math.max(...topProjects.map(p => p.rangeFte), 1) : 1

    const mostAvailable = result.people
      .map(p => ({
        email: p.email,
        displayName: p.displayName,
        freePercent: Math.max(0, (1 - p.rangeAvg) * 100),
      }))
      .filter(p => p.freePercent > 0)
      .sort((a, b) => b.freePercent - a.freePercent)
      .slice(0, 8)

    listsContainer.children = [
      new Container([
        new Container([
          new Container([
            new Text('Top projects by allocated FTE', { type: 'h3', class: 'app-cap-list-title' }),
            buildTopProjectsList(topProjects, {
              maxFte: topProjectsMaxFte,
              onProjectClick: uuid => Router.navigateTo('projects/detail', { query: { uuid } }),
            }),
          ], { class: 'app-cap-list-panel' }),
          new Container([
            new Text('Most available people', { type: 'h3', class: 'app-cap-list-title' }),
            buildAvailabilityList(mostAvailable, {
              onPersonClick: email => Router.navigateTo('profile', { query: { email } }),
            }),
          ], { class: 'app-cap-list-panel' }),
        ], { class: 'app-cap-lists-row' }),
      ], {}),
    ]
  }

  // ---- Initial render ----

  const initialState = getState()
  _lastState = initialState
  rebuildDashboard(initialState)

  // ---- Mount content into the placeholder View ----

  const contentContainer = new Container([
    filterBarView,
    kpiContainer,
    chartSection,
    matrixContainer,
    listsContainer,
  ], { class: 'app-admin-tab-content' })

  view.children = [contentContainer]

  // Refetch allocations + projects (e.g. after an admin edits an allocation) and
  // redraw with the user's current filter state.
  async function refreshData() {
    try {
      const [freshAllocs, freshProjects] = await Promise.all([
        siteApi.list(LIST_ALLOCATIONS).getItems(),
        siteApi.list(LIST_PROJECTS).getItems(
          undefined,
          { viewFields: ['UUID', 'Title', 'Status', 'StartDate', 'ExpectedEndDate', 'CloseDate'] }
        ),
      ])
      normalizedAllocs = freshAllocs.map(normalizeAllocation)
      projectsByUUID = new Map(freshProjects.map(p => [p.UUID, p]))
      rebuildDashboard(_lastState || getState())
    } catch (err) {
      console.error('[TeamTab] refresh after save failed', err)
      Toast.warning('Allocation saved, but the Capacity view could not refresh. Please reload.')
    }
  }

  _demandChart = demandChart
  _rebuildDashboard = rebuildDashboard
  _refreshData = refreshData
  _ready = true
  _busy = false
  }  // end _load()

  return {
    view,

    /** Call when this tab's View becomes active in the ViewSwitcher. */
    onActivate() {
      if (!_ready) {
        // First activation: kick off async data load (non-blocking).
        _load()
      } else if (_demandChart) {
        _demandChart.onActivate()
      }
    },

    /** Refetch data and redraw with the current filter state (called after allocation saves). */
    reload() {
      if (_refreshData) return _refreshData()
      if (!_ready) return _load()
    },
  }
}
