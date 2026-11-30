/**
 * Admin People tab.
 *
 * Shows all P4P members with their profile status, role (inline admin edit),
 * scope membership, and this-month load %. Second section lists profile rows
 * that belong to non-P4P users (read-only).
 *
 * Missing UserProfiles list degrades gracefully with a clear message.
 *
 * @param {object} params
 * @param {object} params.siteApi
 * @param {object[]} params.scopeItems - Loaded Scopes list items
 * @param {Array<{ email: string, displayName: string }>} params.p4pMembers
 * @param {object} params.editor - createAllocationEditor result (shared from admin route)
 * @param {object} params.picker - createProjectPicker result (shared from admin route)
 * @returns {Promise<{ view: View, onActivate: function }>}
 */

import {
  View, Container, Text, Button, Toast, Router,
  FormField, TextInput, ComboBox, CheckBox, Dialog, FieldLabel,
} from '../../../libs/nofbiz/nofbiz.base.js'
import {
  LIST_PROJECTS, LIST_ALLOCATIONS, LIST_SCOPES,
  CAPACITY_DEFAULT_STATUSES, CAPACITY_PLANNED_STATUSES,
  isProjectClosed, P4P_SCOPE_TITLE,
} from '../../../utils/constants.js'
import { loadProfiles, findProfile, syncP4PProfiles, ensureProfile } from '../../../utils/profiles.js'
import { normalizeAllocation, formatPercent } from '../../../utils/allocations.js'
import {
  getRangePreset, buildBuckets, calcCapacity,
} from '../../../utils/capacity-calc.js'
import { buildRoleEditor } from '../../../utils/profile-role-editor.js'
import { buildPersonIdentity } from '../../../utils/person-identity.js'
import { addScopeMember, removeScopeMember, getP4PMembers } from '../../../utils/scopes.js'

/**
 * Compute per-person this-month avg load from normalised allocations + projects.
 * Returns a Map<email (lowercase), fte 0-1>.
 * `today` is passed as a parameter (not module-scope) so it is computed fresh on each call.
 *
 * @param {Array<{ email: string, displayName: string }>} people
 * @param {object[]} normalizedAllocs
 * @param {Map<string, object>} projectsByUUID
 * @param {string} today - ISO date string (YYYY-MM-DD)
 * @returns {Map<string, number>}
 */
function buildMonthLoadMap(people, normalizedAllocs, projectsByUUID, today) {
  const range = getRangePreset('this-month', today)
  const buckets = buildBuckets(range.from, range.to, 'month')

  const result = calcCapacity({
    people,
    allocations: normalizedAllocs,
    projectsByUUID,
    today,
    buckets,
    statuses: CAPACITY_DEFAULT_STATUSES,
    plannedStatuses: CAPACITY_PLANNED_STATUSES,
  })

  const loadMap = new Map()
  for (const p of result.people) {
    loadMap.set((p.email || '').toLowerCase(), p.rangeAvg ?? 0)
  }
  return loadMap
}

/**
 * Build scope pills for a person based on scopeItems.
 * @param {object[]} scopeItems
 * @param {string} email (lowercase)
 * @returns {Container}
 */
function buildScopePills(scopeItems, email) {
  const names = scopeItems
    .filter(s => {
      const members = Array.isArray(s.Members) ? s.Members : []
      return members.some(m => m && (m.email || '').toLowerCase() === email)
    })
    .map(s => s.Title)

  if (names.length === 0) {
    return new Container([], { class: 'app-people-scope-pills' })
  }

  const pills = names.map(name =>
    new Text(name, { type: 'span', class: 'app-people-scope-pill' })
  )
  return new Container(pills, { class: 'app-people-scope-pills' })
}

/**
 * Build a single person row for the P4P table.
 */
function buildPersonRow({
  person, profile, profiles, scopeItems, loadFte, isAdmin,
  siteApi, onRoleSaved, onAddAlloc, onEditScopes,
}) {
  const email = (person.email || '').toLowerCase()
  const displayName = person.displayName || email

  const identityBlock = buildPersonIdentity({
    displayName,
    email,
    onNameClick: () => Router.navigateTo('profile', { query: { email: person.email } }),
  })

  const profileStatusEl = new Text(
    profile ? 'Profile synced' : 'No profile',
    {
      type: 'span',
      class: profile
        ? 'app-people-status app-people-status--ok'
        : 'app-people-status app-people-status--missing',
    }
  )

  const roleEditorEl = buildRoleEditor({
    siteApi, profile: profile || null, profiles, person, isAdmin, onSaved: onRoleSaved,
  })

  const scopePillsEl = buildScopePills(scopeItems, email)

  const editScopesBtn = new Button('Edit scopes', {
    variant: 'secondary',
    class: 'app-cap-text-btn app-people-edit-scopes-btn',
    onClickHandler: () => onEditScopes(person),
  })

  const loadPct = formatPercent(loadFte ?? 0)
  const isOver = (loadFte ?? 0) > 1
  const loadTextEl = new Text(loadPct, {
    type: 'span',
    class: isOver ? 'app-people-load app-people-load--over' : 'app-people-load',
  })
  // "Over allocated" text is a separate element alongside the percent -- color alone is not enough
  const loadRowChildren = [
    loadTextEl,
    new Text('this month', { type: 'span', class: 'app-people-load-label' }),
  ]
  if (isOver) {
    loadRowChildren.push(new Text('Over allocated', { type: 'span', class: 'app-people-load-over-text' }))
  }

  const openBtn = new Button('Open profile', {
    variant: 'secondary',
    class: 'app-btn-secondary app-people-open-btn',
    onClickHandler: () => Router.navigateTo('profile', { query: { email: person.email } }),
  })

  const addAllocBtn = new Button('Add allocation', {
    variant: 'secondary',
    class: 'app-btn-secondary app-people-add-alloc-btn',
    onClickHandler: () => onAddAlloc(person),
  })

  return new Container([
    identityBlock,
    new Container([profileStatusEl, scopePillsEl, editScopesBtn], { class: 'app-people-row-meta' }),
    new Container([roleEditorEl], { class: 'app-people-row-role' }),
    new Container(loadRowChildren, { class: 'app-people-row-load' }),
    new Container([addAllocBtn, openBtn], { class: 'app-people-row-actions' }),
  ], { class: 'app-people-row' })
}

/**
 * Build a read-only row for a non-P4P profile.
 */
function buildNonP4PRow({ profile }) {
  const email = (profile.email || '').toLowerCase()
  const displayName = profile.displayName || email

  const identityBlock = buildPersonIdentity({ displayName, email })

  const openBtn = new Button('Open profile', {
    variant: 'secondary',
    class: 'app-btn-secondary app-people-open-btn',
    onClickHandler: () => Router.navigateTo('profile', { query: { email: profile.email } }),
  })

  return new Container([
    identityBlock,
    new Text(email, { type: 'span', class: 'app-people-email' }),
    new Text(profile.role || '', { type: 'span', class: 'app-people-role-text' }),
    openBtn,
  ], { class: 'app-people-row app-people-row--non-p4p' })
}

export async function createPeopleTab({ siteApi, scopeItems, p4pMembers, editor, picker }) {
  // ---- Mutable data cache (updated each reload) ----
  let _currentScopeItems = [...scopeItems]
  // P4P membership is re-derived from the Scopes list on every reload, so a
  // change made in the Scopes tab moves people between sections here.
  let _p4pMembers = p4pMembers
  let _currentProfiles = []
  let _profilesListMissing = false
  let _currentLoadMap = new Map()
  let _allProjects = []
  let _normalizedAllocs = []
  let _p4pPersonData = []     // { person, profile, loadFte }[]
  let _nonP4PPersonData = []  // { profile }[]
  let _dataReady = false

  // ---- Filter fields (stable across reloads) ----
  const filterField = new FormField({ value: '' })
  const scopeFilterField = new FormField({ value: null })

  // ---- Stable containers ----
  const countTextEl = new Text('', { type: 'span', class: 'app-people-filter-count' })
  const sectionsWrapper = new Container([], { class: 'app-admin-people-sections' })
  const contentArea = new Container([], { class: 'app-admin-people' })

  // scope ComboBox -- created once on first load, dataset updated on each reload
  let scopeComboRef = null
  let contentInitialized = false

  // ---- Edit Scopes Dialog (created once, reused per person) ----
  const editScopesBodyContainer = new Container([], { class: 'app-scopes-checklist' })
  let editScopesCurrentPerson = null
  let editScopesCheckFields = {} // { [scopeId]: { field: FormField<boolean>, scope: object } }

  const editScopesCancelBtn = new Button('Cancel', { variant: 'secondary' })
  const editScopesSaveBtn = new Button('Save scopes', { variant: 'primary' })
  editScopesCancelBtn.onClickHandler = () => editScopesDialog.close()

  const editScopesDialog = new Dialog({
    title: 'Edit scopes',
    closeOnFocusLoss: false,
    content: [
      editScopesBodyContainer,
      new Container([editScopesCancelBtn, editScopesSaveBtn], { class: 'app-modal-actions' }),
    ],
  })

  function openEditScopesDialog(person) {
    editScopesCurrentPerson = person
    editScopesCheckFields = {}
    const personEmailLower = (person.email || '').toLowerCase()
    const activeScopes = _currentScopeItems.filter(s => s.IsActive === true || s.IsActive === 'true')

    const checkBoxRows = activeScopes.map(scope => {
      const members = Array.isArray(scope.Members) ? scope.Members : []
      const isMember = members.some(m => (m.email || '').toLowerCase() === personEmailLower)
      const field = new FormField({ value: isMember })
      editScopesCheckFields[scope.Id] = { field, scope }
      // The bundled CheckBox has no label prop; FieldLabel supplies the label.
      return new FieldLabel(scope.Title, new CheckBox(field, {}), { position: 'right', class: 'app-scopes-checklist-item' })
    })

    editScopesBodyContainer.children = checkBoxRows
    editScopesDialog.open()
  }

  editScopesSaveBtn.onClickHandler = async () => {
    if (!editScopesCurrentPerson) return

    const person = editScopesCurrentPerson
    const personEmailLower = (person.email || '').toLowerCase()
    const changes = []

    for (const [, { field, scope }] of Object.entries(editScopesCheckFields)) {
      const members = Array.isArray(scope.Members) ? scope.Members : []
      const wasAMember = members.some(m => (m.email || '').toLowerCase() === personEmailLower)
      const isNowMember = field.value === true
      if (wasAMember !== isNowMember) changes.push({ scope, isNowMember })
    }

    if (changes.length === 0) {
      Toast.success('No changes to save')
      editScopesDialog.close()
      return
    }

    editScopesSaveBtn.isLoading = true
    const loading = Toast.loading('Saving scopes...')
    const scopesListApi = siteApi.list(LIST_SCOPES)

    const results = await Promise.allSettled(
      changes.map(async ({ scope, isNowMember }) => {
        if (isNowMember) {
          await addScopeMember(scopesListApi, scope, { email: person.email, displayName: person.displayName })
          if (scope.Title === P4P_SCOPE_TITLE) {
            try {
              await ensureProfile(siteApi, person)
            } catch (err) {
              console.warn('[PeopleTab.ensureProfile] failed for', person.email, err)
              Toast.warning(`Could not create profile for ${person.displayName || person.email}. Try syncing.`)
            }
          }
        } else {
          await removeScopeMember(scopesListApi, scope, person.email)
        }
      })
    )

    const failedTitles = changes
      .map((c, i) => (results[i].status === 'rejected' ? c.scope.Title : null))
      .filter(Boolean)

    if (failedTitles.length > 0) {
      failedTitles.forEach(title => {
        const idx = changes.findIndex(c => c.scope.Title === title)
        console.error('[PeopleTab.saveScopes] failed for scope', title, results[idx].reason)
      })
      loading.error(`Failed to update: ${failedTitles.join(', ')}`)
      Toast.warning(`Could not update scopes: ${failedTitles.join(', ')}`)
    } else {
      loading.success('Scopes updated')
    }

    editScopesDialog.close()
    if (editScopesSaveBtn.isAlive) editScopesSaveBtn.isLoading = false
    await reload()
  }

  // ---- Filter subscriptions (set up once) ----
  filterField.subscribe(() => { if (_dataReady && sectionsWrapper.isAlive) rebuildSections() })
  scopeFilterField.subscribe(() => { if (_dataReady && sectionsWrapper.isAlive) rebuildSections() })

  // ---- Helpers ----
  function buildScopeFilterOptions() {
    const active = _currentScopeItems.filter(s => s.IsActive === true || s.IsActive === 'true')
    return [
      { label: 'All scopes', value: '' },
      ...active.map(s => ({ label: s.Title, value: s.Title })),
    ]
  }

  function personMatchesFilters(email, displayName) {
    const textFilter = (filterField.value || '').trim().toLowerCase()
    const scopeFilter = scopeFilterField.value?.value || ''
    if (textFilter) {
      const eml = (email || '').toLowerCase()
      const nm = (displayName || '').toLowerCase()
      if (!eml.includes(textFilter) && !nm.includes(textFilter)) return false
    }
    if (scopeFilter) {
      const eml = (email || '').toLowerCase()
      const inScope = _currentScopeItems.some(s =>
        s.Title === scopeFilter &&
        (Array.isArray(s.Members) ? s.Members : []).some(
          m => (m.email || '').toLowerCase() === eml
        )
      )
      if (!inScope) return false
    }
    return true
  }

  // ---- rebuildSections: applies current filters to cached data ----
  function rebuildSections() {
    const filteredP4P = _p4pPersonData.filter(d =>
      personMatchesFilters(d.person.email, d.person.displayName)
    )
    const filteredNonP4P = _nonP4PPersonData.filter(d =>
      personMatchesFilters(d.profile.email, d.profile.displayName || d.profile.email)
    )
    const totalCount = filteredP4P.length + filteredNonP4P.length
    countTextEl.children = [`${totalCount} ${totalCount === 1 ? 'person' : 'people'}`]

    const hasFilter =
      (filterField.value || '').trim() !== '' ||
      (scopeFilterField.value?.value || '') !== ''

    if (hasFilter && totalCount === 0) {
      const clearBtn = new Button('Clear filters', {
        variant: 'secondary',
        onClickHandler: () => { filterField.value = ''; scopeFilterField.value = null },
      })
      sectionsWrapper.children = [
        new Container([
          new Text('No people match', { type: 'p', class: 'app-empty-state__heading' }),
          clearBtn,
        ], { class: 'app-empty-state' }),
      ]
      return
    }

    const sections = []
    sections.push(buildP4PSectionFromData(filteredP4P))
    const nonP4PSection = buildNonP4PSectionFromData(filteredNonP4P)
    if (nonP4PSection) sections.push(nonP4PSection)
    sectionsWrapper.children = sections
  }

  function buildP4PSectionFromData(filteredData) {
    if (_p4pMembers.length === 0) {
      return new Container([
        new Text('No P4P members', { type: 'h4', class: 'app-empty-state__heading' }),
        new Text('No members in the P4P scope. Add them in the Scopes tab.', {
          type: 'p', class: 'app-empty-state__desc',
        }),
      ], { class: 'app-empty-state' })
    }

    const syncBtn = buildSyncBtn()
    const rows = filteredData.map(({ person, profile, loadFte }) =>
      buildPersonRow({
        person,
        profile,
        profiles: _currentProfiles,
        scopeItems: _currentScopeItems,
        loadFte,
        isAdmin: true,
        siteApi,
        onRoleSaved: async () => {
          try { _currentProfiles = await loadProfiles(siteApi) } catch (err) {
            console.warn('[PeopleTab] could not reload profiles after role save', err)
          }
          await reload()
        },
        onAddAlloc: (person) => {
          const openProjects = _allProjects.filter(p => !isProjectClosed(p))
          picker.open({
            projects: openProjects,
            person,
            allocations: _normalizedAllocs,
            onPicked: (project, existingRows) => {
              editor.open({ project, person, rows: existingRows, onSaved: reload })
            },
          })
        },
        onEditScopes: openEditScopesDialog,
      })
    )

    const header = new Container([
      new Text('P4P Members', { type: 'h3', class: 'app-admin-section-heading' }),
      new Container([syncBtn], { class: 'app-admin-section-actions' }),
    ], { class: 'app-admin-section-header' })

    return new Container([
      header,
      new Container(rows, { class: 'app-people-list' }),
    ], { class: 'app-admin-section' })
  }

  function buildNonP4PSectionFromData(filteredData) {
    if (_profilesListMissing) {
      return new Container([
        new Text(
          'UserProfiles list not found. Run Setup to enable profile management.',
          { type: 'p', class: 'app-people-setup-hint' }
        ),
      ], { class: 'app-admin-section' })
    }
    if (filteredData.length === 0) return null
    const rows = filteredData.map(({ profile }) => buildNonP4PRow({ profile }))
    return new Container([
      new Text('Other Profiles', { type: 'h3', class: 'app-admin-section-heading' }),
      new Container(rows, { class: 'app-people-list app-people-list--non-p4p' }),
    ], { class: 'app-admin-section' })
  }

  function buildSyncBtn() {
    const btn = new Button('Sync P4P profiles', { variant: 'secondary', class: 'app-btn-secondary' })
    btn.setEventHandler('click', async () => {
      btn.isLoading = true
      const loading = Toast.loading('Syncing profiles...')
      try {
        const result = await syncP4PProfiles(siteApi, {
          onProgress: ({ message }) => { if (loading.update) loading.update(`Syncing... ${message}`) },
        })
        loading.success(`Profiles synced (${result.created.length} new)`)
        await reload()
      } catch (err) {
        console.error('[PeopleTab] syncP4PProfiles failed', err)
        loading.error('Sync failed. See console for details.')
      } finally {
        if (btn.isAlive) btn.isLoading = false
      }
    })
    return btn
  }

  async function reload() {
    if (!contentInitialized) {
      contentArea.children = [new Text('Loading...', { type: 'p', class: 'app-admin-loading' })]
    }

    const today = new Date().toISOString().split('T')[0]

    // Re-fetch scopes for freshness
    try {
      _currentScopeItems = await siteApi.list(LIST_SCOPES).getItems()
      _p4pMembers = getP4PMembers(_currentScopeItems)
    } catch (err) {
      console.warn('[PeopleTab] could not reload scopes', err)
    }

    try {
      ;[_allProjects, _normalizedAllocs] = await Promise.all([
        siteApi.list(LIST_PROJECTS).getItems().then(items => items),
        siteApi.list(LIST_ALLOCATIONS).getItems().then(items => items.map(normalizeAllocation)),
      ])
    } catch (err) {
      console.error('[PeopleTab] Failed to load projects or allocations', err)
      if (!contentInitialized) {
        contentArea.children = [
          new Text('Could not load data. Please reload.', { type: 'p', class: 'app-error-text' }),
        ]
      }
      return
    }

    _profilesListMissing = false
    try {
      _currentProfiles = await loadProfiles(siteApi)
    } catch (err) {
      _profilesListMissing = true
      // loadProfiles already logs the error
    }

    const projectsByUUID = new Map(_allProjects.map(p => [p.UUID, p]))
    const p4pEmailSet = new Set(_p4pMembers.map(m => (m.email || '').toLowerCase()))

    _currentLoadMap = buildMonthLoadMap(
      _p4pMembers.map(m => ({ ...m, isP4P: true })),
      _normalizedAllocs,
      projectsByUUID,
      today
    )

    _p4pPersonData = _p4pMembers.map(person => ({
      person,
      profile: findProfile(_currentProfiles, (person.email || '').toLowerCase()),
      loadFte: _currentLoadMap.get((person.email || '').toLowerCase()) ?? 0,
    }))

    _nonP4PPersonData = _profilesListMissing ? [] : _currentProfiles
      .filter(p => !p4pEmailSet.has((p.email || '').toLowerCase()))
      .map(profile => ({ profile }))

    if (!contentInitialized) {
      contentInitialized = true

      const scopeCombo = new ComboBox(scopeFilterField, buildScopeFilterOptions(), {
        allowFiltering: false,
        placeholder: 'All scopes',
      })
      scopeComboRef = scopeCombo

      const filterInput = new TextInput(filterField, { placeholder: 'Filter by name or email' })
      const filterBar = new Container(
        [filterInput, scopeCombo, countTextEl],
        { class: 'app-people-filter-bar' }
      )

      if (!contentArea.isAlive) return
      contentArea.children = [filterBar, sectionsWrapper]
    } else {
      if (scopeComboRef && scopeComboRef.isAlive) {
        scopeComboRef.dataset = buildScopeFilterOptions()
      }
    }

    _dataReady = true
    rebuildSections()
  }

  // Dialog lives in the View so the Router mounts it with the route
  const view = new View([contentArea, editScopesDialog])
  return { view, onActivate: reload }
}
