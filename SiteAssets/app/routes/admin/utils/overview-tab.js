/**
 * Admin Global Overview tab.
 *
 * Shows a site-wide summary:
 *   1. Stat strip (programs, projects, proposals, people, FTE)
 *   2. Filter bar (range + statuses; no people filter)
 *   3. Umbrella: global hierarchy using buildForestTreeData (all programs + projects)
 *   4. Allocation by project: bar list sorted by FTE
 *   5. Allocation by program: each program's FTE = sum over its subtree
 *   6. Who works on what: people x projects cross matrix
 *   7. Proposals: hairline list
 *
 * Lazy-load pattern: data fetched on first onActivate() call.
 *
 * @param {object} params
 * @param {object} params.siteApi
 * @param {Array} params.allProjects  - all projects from admin route
 * @param {Array} params.allPrograms  - all programs from admin route
 * @param {Array<{ email: string, displayName: string }>} params.p4pMembers
 * @returns {{ view: View, onActivate: function, onDeactivate: function, reload: function }}
 */

import {
  View, Container, Text, Button, Toast,
} from '../../../libs/nofbiz/nofbiz.base.js'
import {
  LIST_ALLOCATIONS, LIST_PROPOSALS, LIST_DEFINITIONS,
  CAPACITY_DEFAULT_STATUSES, CAPACITY_PLANNED_STATUSES,
} from '../../../utils/constants.js'
import { loadDefinitions } from '../../../utils/definitions.js'
import { normalizeAllocation } from '../../../utils/allocations.js'
import {
  buildBuckets, defaultGranularity, getRangePreset, calcCapacity,
  pivotCapacityByProject,
} from '../../../utils/capacity-calc.js'
import { Router } from '../../../libs/nofbiz/nofbiz.base.js'
import {
  createCapacityFilterBar, buildKpiTiles,
  buildTopProjectsList, buildCrossMatrix,
} from '../../../utils/capacity-views.js'
import { buildTreeData, buildForestTreeData } from '../../../utils/tree-viz.js'
import { createUmbrellaViews } from '../../../utils/umbrella-views.js'

export function createOverviewTab({ siteApi, allProjects, allPrograms, p4pMembers }) {
  // ---- Snapshot today ----

  const now = new Date()
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  // ---- Placeholder View ----

  const placeholder = new Container([
    new Text('Loading overview...', { type: 'p', class: 'app-cap-empty-text' }),
  ], { class: 'app-cap-empty' })

  // View-level handler: runs on every show(), including the first render as the
  // default admin view (ViewSwitcher's own onRefreshHandler skips the first view).
  const view = new View([placeholder], { onRefreshHandler: () => activate() })

  // State shared between _load closure and lifecycle methods.
  let _busy = false
  let _ready = false
  let _umbrellaActivate = null
  let _umbrellaDeactivate = null
  let _rebuildSections = null
  let _refreshData = null
  let _lastState = null

  async function _load() {
    if (_busy) return
    _busy = true

    // ---- Data loading ----

    let allAllocations, allProposals, defs
    try {
      ;[allAllocations, allProposals, defs] = await Promise.all([
        siteApi.list(LIST_ALLOCATIONS).getItems(),
        siteApi.list(LIST_PROPOSALS).getItems(),
        loadDefinitions(siteApi),
      ])
    } catch (err) {
      console.error('[OverviewTab] failed to load data', err)
      Toast.error('Could not load Overview data. Please reload.')
      view.children = [new Text('Could not load overview data. Please reload.', { type: 'p', class: 'app-error-text' })]
      _busy = false
      return
    }

    let normalizedAllocs = allAllocations.map(normalizeAllocation)

    // ---- P4P email set ----

    const p4pEmailSet = new Set(p4pMembers.map(m => m.email.toLowerCase()))

    // ---- Active statuses ----

    const activeStatuses = defs.get('ProjectStatuses') || []

    // ---- Stat strip (static -- counts all items, not range-filtered) ----

    const openProjects = allProjects.filter(p => !['Completed', 'Stopped'].includes(p.Status))
    const closedProjects = allProjects.filter(p => p.Status === 'Completed' || p.Status === 'Stopped')

    // ---- Umbrella view (global forest) ----

    const taggedProjects = allProjects.map(p => ({ ...p, _type: 'project' }))
    const taggedPrograms = allPrograms.map(p => ({ ...p, _type: 'program' }))
    const allNodes = [...taggedPrograms, ...taggedProjects]

    const forestRoot = buildForestTreeData(allNodes)

    const { panel: umbrellaPanel, onActivate: umbActivate, onDeactivate: umbDeactivate } = createUmbrellaViews({
      treeData: forestRoot,
      onNodeClick: (node) => {
        if (node.type === 'program') {
          Router.navigateTo('programs/detail', { query: { uuid: node.id } })
        } else {
          Router.navigateTo('projects/detail', { query: { uuid: node.id } })
        }
      },
      options: { showCurrentItemLegend: false },
    })

    _umbrellaActivate = umbActivate
    _umbrellaDeactivate = umbDeactivate

    // ---- projectsByUUID for capacity calc ----

    const projectsByUUID = new Map(allProjects.map(p => [p.UUID, p]))

    // ---- Capacity sections (driven by filter bar) ----

    const kpiContainer = new Container([], {})
    const projectsBarContainer = new Container([], {})
    const programsBarContainer = new Container([], {})
    const crossMatrixContainer = new Container([], {})

    function buildProgramSubtreeUUIDs(programUUID, uuidSet) {
      const result = new Set()
      function walk(uuid) {
        if (result.has(uuid)) return
        result.add(uuid)
        for (const node of allNodes) {
          if (!node.LinkedPrograms) continue
          const links = node.LinkedPrograms.split(';').map(s => s.trim()).filter(Boolean)
          if (links.includes(uuid) && !result.has(node.UUID)) walk(node.UUID)
        }
      }
      walk(programUUID)
      return result
    }

    function buildPeopleFull() {
      const people = p4pMembers.map(m => ({
        email: m.email.toLowerCase(),
        displayName: m.displayName,
        isP4P: true,
      }))
      const seenEmails = new Set(people.map(p => p.email))
      for (const alloc of normalizedAllocs) {
        const email = alloc.email.toLowerCase()
        if (!email || seenEmails.has(email)) continue
        seenEmails.add(email)
        people.push({ email, displayName: alloc.displayName || email, isP4P: false })
      }
      return people
    }

    function rebuildSections(state) {
      const { from, to, granularity, statuses } = state

      // Update range KPIs with allocation info
      const people = buildPeopleFull()
      const buckets = buildBuckets(from, to, granularity)

      let allocatedCount = 0
      let allocatedFte = 0

      if (statuses && statuses.length > 0) {
        const result = calcCapacity({
          people,
          allocations: normalizedAllocs,
          projectsByUUID,
          today: todayStr,
          buckets,
          statuses,
          plannedStatuses: CAPACITY_PLANNED_STATUSES,
        })

        allocatedCount = result.people.filter(p => p.rangeAvg > 0).length
        allocatedFte = result.team.rangeAvg

        // ---- Stat strip ----
        kpiContainer.children = [buildKpiTiles([
          { label: 'Programs', value: String(allPrograms.length), tone: 'default' },
          { label: 'Open projects', value: String(openProjects.length), tone: 'default' },
          { label: 'Closed projects', value: String(closedProjects.length), tone: 'muted' },
          { label: 'Proposals', value: String(allProposals.length), tone: 'default' },
          { label: 'People allocated', value: String(allocatedCount), detail: 'in selected range', tone: 'default' },
          { label: 'Allocated FTE', value: allocatedFte.toFixed(1) + ' FTE', detail: 'range average', tone: 'default' },
        ])]

        // ---- Allocation by project ----
        // Exclude projects with 0 FTE in the range (item 4/5e)
        const pivoted = pivotCapacityByProject(result).filter(p => p.rangeFte > 0)
        projectsBarContainer.children = [
          buildTopProjectsList(pivoted, {
            limit: 20,
            showStatus: true,
            onProjectClick: uuid => Router.navigateTo('projects/detail', { query: { uuid } }),
            detailFn: proj => proj.people.length === 1 ? '1 person' : `${proj.people.length} people`,
          }),
        ]

        // ---- Allocation by program ----
        const programFtes = allPrograms.map(prog => {
          const subtreeUUIDs = buildProgramSubtreeUUIDs(prog.UUID, new Set())
          const fte = pivoted
            .filter(p => subtreeUUIDs.has(p.uuid))
            .reduce((sum, p) => sum + p.rangeFte, 0)
          return { uuid: prog.UUID, title: prog.Title, rangeFte: fte, status: '', planned: false }
        }).sort((a, b) => b.rangeFte - a.rangeFte)

        const unattachedProjects = pivoted.filter(p => {
          for (const prog of allPrograms) {
            const subtree = buildProgramSubtreeUUIDs(prog.UUID, new Set())
            if (subtree.has(p.uuid)) return false
          }
          return true
        })
        const unattachedFte = unattachedProjects.reduce((sum, p) => sum + p.rangeFte, 0)
        if (unattachedFte > 0) {
          programFtes.push({ uuid: '__none__', title: 'Not under a program', rangeFte: unattachedFte, status: '', planned: false })
        }

        programsBarContainer.children = [
          buildTopProjectsList(programFtes.filter(p => p.rangeFte > 0), {
            limit: 20,
            showStatus: false,
            onProjectClick: uuid => {
              if (uuid !== '__none__') Router.navigateTo('programs/detail', { query: { uuid } })
            },
          }),
        ]

        // ---- Who works on what: cross matrix ----
        crossMatrixContainer.children = [
          buildCrossMatrix({
            projects: pivoted,
            people: result.people,
            onProjectClick: uuid => Router.navigateTo('projects/detail', { query: { uuid } }),
            onPersonClick: email => Router.navigateTo('profile', { query: { email } }),
          }),
        ]
      } else {
        // No statuses selected
        kpiContainer.children = [buildKpiTiles([
          { label: 'Programs', value: String(allPrograms.length), tone: 'default' },
          { label: 'Open projects', value: String(openProjects.length), tone: 'default' },
          { label: 'Closed projects', value: String(closedProjects.length), tone: 'muted' },
          { label: 'Proposals', value: String(allProposals.length), tone: 'default' },
          { label: 'People allocated', value: '-', tone: 'muted' },
          { label: 'Allocated FTE', value: '-', tone: 'muted' },
        ])]
        projectsBarContainer.children = []
        programsBarContainer.children = []
        crossMatrixContainer.children = []
      }
    }

    // ---- Filter bar ----

    const { view: filterBarView, getState } = createCapacityFilterBar({
      today: todayStr,
      statusOptions: activeStatuses,
      initialStatuses: CAPACITY_DEFAULT_STATUSES,
      showPeopleFilter: false,
      onChange: (state) => {
        _lastState = state
        rebuildSections(state)
      },
    })

    const initialState = getState()
    _lastState = initialState
    rebuildSections(initialState)

    // ---- Proposals list ----

    const proposalRows = allProposals.map(proposal => {
      const statusEl = proposal.Status
        ? new Text(proposal.Status, { type: 'span', class: 'app-status-badge app-status--pipeline' })
        : null
      const scopeEl = proposal.PMScope
        ? new Text(proposal.PMScope, { type: 'span', class: 'app-cap-sort-label' })
        : null
      const nameEl = new Button(proposal.Title, {
        variant: 'ghost',
        class: 'app-cap-link app-cap-bar-name app-cap-bar-name--link',
        onClickHandler: () => Router.navigateTo('proposals/detail', { query: { uuid: proposal.UUID } }),
      })
      const metaChildren = [nameEl]
      if (statusEl) metaChildren.push(statusEl)
      if (scopeEl) metaChildren.push(scopeEl)
      return new Container(metaChildren, { class: 'app-overview-proposal-row' })
    })

    const proposalsList = proposalRows.length > 0
      ? new Container(proposalRows, { class: 'app-overview-proposals-list' })
      : new Container(
          [new Text('No proposals.', { type: 'p', class: 'app-cap-empty-text' })],
          { class: 'app-cap-empty' }
        )

    // ---- Build full layout ----

    const contentContainer = new Container([
      kpiContainer,
      filterBarView,
      new Container([
        new Text('Programs and projects', { type: 'h3', class: 'app-cap-section-heading' }),
        umbrellaPanel,
      ], { class: 'app-cap-section' }),
      new Container([
        new Text('Allocation by project', { type: 'h3', class: 'app-cap-section-heading' }),
        projectsBarContainer,
      ], { class: 'app-cap-section' }),
      new Container([
        new Text('Allocation by program', { type: 'h3', class: 'app-cap-section-heading' }),
        programsBarContainer,
      ], { class: 'app-cap-section' }),
      new Container([
        new Text('Who works on what', { type: 'h3', class: 'app-cap-section-heading' }),
        crossMatrixContainer,
      ], { class: 'app-cap-section' }),
      new Container([
        new Text('Proposals', { type: 'h3', class: 'app-cap-section-heading' }),
        proposalsList,
      ], { class: 'app-cap-section' }),
    ], { class: 'app-admin-tab-content' })

    view.children = [contentContainer]

    // Refetch allocations after an editor save (keeps data fresh without full reload)
    async function refreshData() {
      try {
        const freshAllocs = await siteApi.list(LIST_ALLOCATIONS).getItems()
        normalizedAllocs = freshAllocs.map(normalizeAllocation)
        if (_lastState) rebuildSections(_lastState)
      } catch (err) {
        console.error('[OverviewTab] refresh after save failed', err)
        Toast.warning('Allocation saved, but the Overview could not refresh. Please reload.')
      }
    }

    _rebuildSections = rebuildSections
    _refreshData = refreshData
    _ready = true
    _busy = false
  }  // end _load()

  function activate() {
    if (_ready) {
      if (_umbrellaActivate) _umbrellaActivate()
      return
    }
    // Load in flight: setting view.children re-shows the View and re-enters here;
    // the pending load activates the umbrella once when it finishes.
    if (_busy) return
    _load().then(() => {
      if (_umbrellaActivate) _umbrellaActivate()
    })
  }

  return {
    view,

    onActivate: activate,

    onDeactivate() {
      if (_umbrellaDeactivate) _umbrellaDeactivate()
    },

    reload() {
      if (_refreshData) return _refreshData()
      if (!_ready) return _load()
    },
  }
}
