import {
  View, Container, Text, TextInput, Button, FormField, Toast, Dialog, ComboBox,
} from '../../../libs/nofbiz/nofbiz.base.js'
import { P4P_SCOPE_TITLE } from '../../../utils/constants.js'
import { ensureProfile } from '../../../utils/profiles.js'
import {
  addScopeMember, removeScopeMember, countScopeUsage, renameScopeEverywhere,
} from '../../../utils/scopes.js'
import { buildPersonIdentity } from '../../../utils/person-identity.js'

/**
 * Build the Scopes admin tab as a two-pane layout.
 *
 * Left pane: "New scope" button, filter input, selectable scope list (P4P first,
 * then others alphabetically, disabled group at the bottom).
 *
 * Right pane: selected scope details -- name, member count, action buttons
 * (Rename / Disable|Enable / Delete for non-P4P), member filter + add combo,
 * hairline member rows with revealed Remove button.
 *
 * Returns `{ view, onActivate }`. Wire `onActivate` as the ViewSwitcher
 * onRefreshHandler for the 'scopes' view so the list stays fresh on tab focus.
 *
 * @param {object} opts
 * @param {object} opts.listApi     - ListApi for the Scopes list
 * @param {object[]} opts.scopeItems - Initial scope rows (active + inactive)
 * @param {Array<{ label: string, value: { email: string, displayName: string } }>} opts.memberOptions
 * @param {object} opts.siteApi
 * @returns {{ view: View, onActivate: function }}
 */
export function createScopesTab({ listApi, scopeItems, memberOptions = [], siteApi }) {
  let currentItems = scopeItems.slice()

  // Currently selected scope Id. Defaults to P4P (or first active scope).
  let selectedId = findDefaultSelectedId(currentItems)

  // Cleanup function for FormFields owned by the current right-pane session.
  // Called before every scope switch and before every full refresh.
  let _disposeRightPane = () => {}

  // -------------------------------------------------------------------------
  // Pure helpers
  // -------------------------------------------------------------------------

  function findDefaultSelectedId(items) {
    const p4p = items.find(s => s.Title === P4P_SCOPE_TITLE)
    if (p4p) return p4p.Id
    const first = items.find(s => s.IsActive === true || s.IsActive === 'true')
    return first ? first.Id : null
  }

  function isRowActive(row) {
    return row.IsActive === true || row.IsActive === 'true'
  }

  function memberCount(row) {
    return Array.isArray(row.Members) ? row.Members.length : 0
  }

  function countLabel(n) {
    return `${n} ${n === 1 ? 'member' : 'members'}`
  }

  /**
   * Format an impact count into a readable English string.
   * Returns null when all counts are zero.
   */
  function formatImpact({ projects, programs, proposals }) {
    const parts = []
    if (projects > 0) parts.push(`${projects} ${projects === 1 ? 'project' : 'projects'}`)
    if (programs > 0) parts.push(`${programs} ${programs === 1 ? 'program' : 'programs'}`)
    if (proposals > 0) parts.push(`${proposals} ${proposals === 1 ? 'proposal' : 'proposals'}`)
    if (parts.length === 0) return null
    if (parts.length === 1) return parts[0]
    if (parts.length === 2) return `${parts[0]} and ${parts[1]}`
    return `${parts[0]}, ${parts[1]} and ${parts[2]}`
  }

  // -------------------------------------------------------------------------
  // Shared confirm Dialog
  // Re-used for remove-member, disable-scope, delete-scope, disable-instead.
  // Content is rebuilt per open via the children setter.
  // -------------------------------------------------------------------------

  const confirmContentContainer = new Container([], { class: 'app-modal-body' })
  const confirmDialog = new Dialog({
    title: 'Please confirm',
    class: 'app-modal-shell app-modal-shell--danger',
    closeOnFocusLoss: false,
    content: [confirmContentContainer],
  })

  /**
   * Open the shared confirm dialog with custom heading, body, and confirm action.
   * @param {{ heading: string, body: string, confirmLabel: string, confirmVariant?: string, onConfirm: function }} opts
   */
  function openConfirmDialog({ heading, body, confirmLabel, confirmVariant, onConfirm }) {
    const cancelBtn = new Button('Cancel', {
      variant: 'secondary',
      onClickHandler: () => confirmDialog.close(),
    })
    const actionBtn = new Button(confirmLabel, {
      variant: confirmVariant || 'danger',
      onClickHandler: async () => {
        actionBtn.isLoading = true
        try {
          await onConfirm()
        } catch (err) {
          console.error('[ScopesTab.confirmDialog] action threw', err)
        } finally {
          if (actionBtn.isAlive) actionBtn.isLoading = false
        }
      },
    })
    confirmContentContainer.children = [
      new Text(heading, { type: 'p', class: 'app-modal-subheading' }),
      new Text(body, { type: 'p' }),
      new Container([cancelBtn, actionBtn], { class: 'app-modal-actions' }),
    ]
    confirmDialog.open()
  }

  // -------------------------------------------------------------------------
  // New scope Dialog
  // -------------------------------------------------------------------------

  const newScopeNameField = new FormField({ value: '' })
  const newScopeInput = new TextInput(newScopeNameField, { placeholder: 'Scope name' })
  const newScopeCancelBtn = new Button('Cancel', {
    variant: 'secondary',
    onClickHandler: () => {},
  })
  const newScopeCreateBtn = new Button('Create scope', {
    variant: 'primary',
    onClickHandler: () => {},
  })

  const newScopeDialog = new Dialog({
    title: 'New scope',
    closeOnFocusLoss: false,
    content: [
      newScopeInput,
      new Container([newScopeCancelBtn, newScopeCreateBtn], { class: 'app-modal-actions' }),
    ],
  })

  newScopeCancelBtn.onClickHandler = () => {
    newScopeNameField.value = ''
    newScopeDialog.close()
  }

  newScopeCreateBtn.onClickHandler = async () => {
    const trimmed = (newScopeNameField.value || '').trim()
    if (!trimmed) {
      Toast.error('Scope name cannot be empty')
      return
    }
    const dup = currentItems.find(s => s.Title.toLowerCase() === trimmed.toLowerCase())
    if (dup) {
      const disabled = !isRowActive(dup)
      const suffix = disabled ? ' Enable it in the Disabled group on the left.' : ''
      Toast.error(`A scope with that name already exists.${suffix}`)
      return
    }
    newScopeCreateBtn.isLoading = true
    const loading = Toast.loading('Creating scope...')
    try {
      await listApi.createItem({ Title: trimmed, IsActive: 'true', Members: [] })
      loading.success('Scope created')
      newScopeNameField.value = ''
      newScopeDialog.close()
      // Reload and auto-select the new scope
      selectedId = null
      await fullRefresh()
      const newRow = currentItems.find(s => s.Title === trimmed)
      if (newRow) activateScope(newRow)
    } catch (err) {
      console.error('[ScopesTab.createScope] createItem failed', err)
      loading.error('Failed to create scope')
    } finally {
      if (newScopeCreateBtn.isAlive) newScopeCreateBtn.isLoading = false
    }
  }

  // -------------------------------------------------------------------------
  // Rename Dialog
  // -------------------------------------------------------------------------

  const renameNameField = new FormField({ value: '' })
  const renameNameInput = new TextInput(renameNameField, { placeholder: 'Scope name' })
  const renameImpactEl = new Text('', { type: 'p', class: 'app-scope-rename-impact' })

  const renameCancelBtn = new Button('Cancel', {
    variant: 'secondary',
    onClickHandler: () => {},
  })
  const renameConfirmBtn = new Button('Rename', {
    variant: 'primary',
    onClickHandler: () => {},
  })

  const renameScopeDialog = new Dialog({
    title: 'Rename scope',
    closeOnFocusLoss: false,
    content: [
      renameNameInput,
      renameImpactEl,
      new Container([renameCancelBtn, renameConfirmBtn], { class: 'app-modal-actions' }),
    ],
  })

  renameCancelBtn.onClickHandler = () => {
    renameNameField.value = ''
    renameScopeDialog.close()
  }
  renameConfirmBtn.onClickHandler = () => execRename()

  let _renameTargetRow = null

  async function openRenameDialog(row) {
    _renameTargetRow = row
    renameNameField.value = row.Title
    renameImpactEl.children = ['Checking usage...']
    renameScopeDialog.open()
    try {
      const usage = await countScopeUsage(siteApi, row.Title)
      const impactStr = formatImpact(usage)
      renameImpactEl.children = [
        impactStr
          ? `${impactStr} use this scope and will be updated to the new name.`
          : 'No items use this scope.',
      ]
    } catch (err) {
      console.error('[ScopesTab.openRenameDialog] countScopeUsage failed', err)
      renameImpactEl.children = ['Could not check usage. Renaming will still cascade if needed.']
    }
  }

  async function execRename() {
    if (!_renameTargetRow) return
    const newTitle = (renameNameField.value || '').trim()
    if (!newTitle) {
      Toast.error('Scope name cannot be empty')
      return
    }
    const isSame = newTitle.toLowerCase() === (_renameTargetRow.Title || '').toLowerCase()
    if (isSame) {
      renameScopeDialog.close()
      return
    }
    const dup = currentItems.find(
      s => s.Id !== _renameTargetRow.Id && s.Title.toLowerCase() === newTitle.toLowerCase()
    )
    if (dup) {
      Toast.error('A scope with that name already exists.')
      return
    }
    renameConfirmBtn.isLoading = true
    const loading = Toast.loading('Renaming scope...')
    try {
      // Re-fetch to get a fresh etag in case the dialog was open for a while
      const freshItems = await listApi.getItems()
      const freshRow = freshItems.find(r => r.Id === _renameTargetRow.Id)
      if (!freshRow) {
        loading.error('Scope no longer exists')
        return
      }
      const { failed, errors } = await renameScopeEverywhere(siteApi, freshRow, newTitle)
      errors.forEach(e => console.error('[ScopesTab.rename] cascade update failed', e))
      loading.success('Scope renamed')
      if (failed > 0) {
        Toast.warning(
          `${failed} ${failed === 1 ? 'item' : 'items'} still use the old name; ` +
          'retry the rename or fix them by hand.'
        )
      }
      renameScopeDialog.close()
      await fullRefresh()
    } catch (err) {
      console.error('[ScopesTab.rename] failed', err)
      loading.error('Failed to rename scope')
    } finally {
      if (renameConfirmBtn.isAlive) renameConfirmBtn.isLoading = false
    }
  }

  // -------------------------------------------------------------------------
  // Left pane: "New scope" button, filter input, scope list
  // -------------------------------------------------------------------------

  const leftFilterField = new FormField({ value: '' })
  const leftFilterInput = new TextInput(leftFilterField, { placeholder: 'Filter scopes...' })
  const leftListContainer = new Container([], { class: 'app-scope-left-list' })

  leftFilterField.subscribe(() => {
    if (leftListContainer.isAlive) {
      leftListContainer.children = buildLeftList(currentItems)
    }
  })

  const newScopeBtn = new Button('New scope', {
    variant: 'primary',
    class: 'app-scope-left-new-btn',
    onClickHandler: () => newScopeDialog.open(),
  })

  const leftPane = new Container(
    [newScopeBtn, leftFilterInput, leftListContainer],
    { class: 'app-scope-left-pane' }
  )

  // -------------------------------------------------------------------------
  // Right pane container: children replaced on scope switch
  // -------------------------------------------------------------------------

  const rightPaneContainer = new Container([], { class: 'app-scope-right-pane' })

  // -------------------------------------------------------------------------
  // Two-pane layout
  // -------------------------------------------------------------------------

  const twoPane = new Container([leftPane, rightPaneContainer], { class: 'app-scope-two-pane' })

  // -------------------------------------------------------------------------
  // Build left list
  // -------------------------------------------------------------------------

  function buildLeftList(items) {
    const active = items.filter(isRowActive)
    const inactive = items.filter(r => !isRowActive(r))

    const p4p = active.find(s => s.Title === P4P_SCOPE_TITLE)
    const others = [...active.filter(s => s.Title !== P4P_SCOPE_TITLE)].sort((a, b) =>
      a.Title.localeCompare(b.Title)
    )
    const orderedActive = p4p ? [p4p, ...others] : others

    const filter = (leftFilterField.value || '').trim().toLowerCase()

    const filteredActive = filter
      ? orderedActive.filter(s => s.Title.toLowerCase().includes(filter))
      : orderedActive

    const filteredInactive = filter
      ? inactive.filter(s => s.Title.toLowerCase().includes(filter))
      : inactive

    const result = filteredActive.map(row => buildLeftRow(row, false))

    if (filteredInactive.length > 0) {
      result.push(
        new Text('Disabled', { type: 'span', class: 'app-scope-left-group-label' }),
        ...filteredInactive.map(row => buildLeftRow(row, true))
      )
    }

    if (result.length === 0) {
      return [new Text('No scopes match.', { type: 'p', class: 'app-scope-empty' })]
    }

    return result
  }

  function buildLeftRow(row, isMuted) {
    const isSelected = row.Id === selectedId
    const count = memberCount(row)

    const inner = new Container(
      [
        new Text(row.Title, { type: 'span', class: 'app-scope-left-row-name' }),
        new Text(String(count), { type: 'span', class: 'app-scope-left-row-count' }),
      ],
      { class: 'app-scope-left-row-inner' }
    )

    const classes = [
      'app-scope-left-row',
      isSelected ? 'app-scope-left-row--selected' : '',
      isMuted ? 'app-scope-left-row--muted' : '',
    ].filter(Boolean).join(' ')

    return new Button(inner, {
      variant: 'secondary',
      class: classes,
      onClickHandler: () => activateScope(row),
    })
  }

  // -------------------------------------------------------------------------
  // Build right pane for a scope
  // Sets rightPaneContainer.children and registers cleanup in _disposeRightPane.
  // Called by activateScope and fullRefresh after disposing the previous pane.
  // -------------------------------------------------------------------------

  function buildRightPane(row) {
    if (!row) {
      _disposeRightPane = () => {}
      if (rightPaneContainer.isAlive) {
        rightPaneContainer.children = [
          new Text(
            'No scopes available. Use the button above to create one.',
            { type: 'p', class: 'app-scope-empty' }
          ),
        ]
      }
      return
    }

    const isP4P = row.Title === P4P_SCOPE_TITLE
    const active = isRowActive(row)

    // FormFields for this scope session. Disposed when switching away.
    const filterField = new FormField({ value: '' })
    const addField = new FormField({ value: null })
    _disposeRightPane = () => {
      filterField.dispose()
      addField.dispose()
    }

    // Mutable row reference: updated after every SP refresh
    let currentRow = row
    let isSaving = false

    // Sub-components updated in-place (not rebuilt on member add/remove)
    const countTextEl = new Text('', { type: 'span', class: 'app-scope-member-count' })
    const memberListEl = new Container([], { class: 'app-scope-member-list' })

    function getMembers() {
      return Array.isArray(currentRow.Members) ? currentRow.Members : []
    }

    function getFilterText() {
      return (filterField.value || '').trim().toLowerCase()
    }

    function getAddOptions() {
      const memberEmails = new Set(getMembers().map(m => (m.email || '').toLowerCase()))
      return memberOptions.filter(
        opt => !memberEmails.has((opt.value.email || '').toLowerCase())
      )
    }

    /**
     * @param {object[]} members
     * @param {boolean} readOnly - true for disabled scopes: no Remove button
     */
    function buildMemberRows(members, readOnly) {
      const filter = getFilterText()
      const filtered = filter
        ? members.filter(m => {
            const name = (m.displayName || '').toLowerCase()
            const email = (m.email || '').toLowerCase()
            return name.includes(filter) || email.includes(filter)
          })
        : members

      if (filtered.length === 0 && filter) {
        const clearBtn = new Button('Clear filter', {
          variant: 'secondary',
          class: 'app-cap-text-btn',
          onClickHandler: () => { filterField.value = '' },
        })
        return [
          new Container(
            [
              new Text(`No members match "${filter}".`, { type: 'span', class: 'app-scope-empty' }),
              clearBtn,
            ],
            { class: 'app-scope-empty-row' }
          ),
        ]
      }
      if (filtered.length === 0) {
        return [
          new Text(
            readOnly
              ? 'No members.'
              : 'No members yet. Use "Add a member" to add people from the platform groups.',
            { type: 'p', class: 'app-scope-empty' }
          ),
        ]
      }

      const sorted = [...filtered].sort((a, b) =>
        (a.displayName || '').localeCompare(b.displayName || '')
      )
      return sorted.map(member => {
        const identity = buildPersonIdentity({
          displayName: member.displayName,
          email: member.email,
        })
        if (readOnly) {
          return new Container([identity], { class: 'app-scope-member-row' })
        }
        const removeBtn = new Button('Remove', {
          variant: 'secondary',
          class: 'app-cap-text-btn app-scope-row-action',
          onClickHandler: () => {
            openConfirmDialog({
              heading: `Remove ${member.displayName || member.email} from ${currentRow.Title}?`,
              body: 'They lose any access granted through this scope.',
              confirmLabel: 'Remove',
              onConfirm: async () => {
                confirmDialog.close()
                await execRemoveMember(member)
              },
            })
          },
        })
        return new Container([identity, removeBtn], { class: 'app-scope-member-row' })
      })
    }

    // Update sub-components and left list count after any SP change
    function refreshMemberContent() {
      const all = getMembers()
      countTextEl.children = [countLabel(all.length)]
      memberListEl.children = buildMemberRows(all, !active)
      if (active && addCombo) addCombo.dataset = getAddOptions()
      if (leftListContainer.isAlive) {
        leftListContainer.children = buildLeftList(currentItems)
      }
    }

    async function refreshFromSP() {
      try {
        const freshItems = await listApi.getItems()
        currentItems = freshItems
        const freshRow = freshItems.find(r => r.Id === currentRow.Id)
        if (freshRow) currentRow = freshRow
      } catch (err) {
        console.error('[ScopesTab.refreshFromSP] getItems failed', err)
        Toast.error('Failed to reload scope')
      }
      refreshMemberContent()
    }

    async function execRemoveMember(member) {
      const loading = Toast.loading(`Removing ${member.displayName || member.email}...`)
      try {
        await removeScopeMember(listApi, currentRow, member.email)
        loading.success('Member removed')
        await refreshFromSP()
      } catch (err) {
        console.error('[ScopesTab.removeMember] updateItem failed', err)
        if (err?.name === 'ConcurrencyConflict') {
          loading.error('This scope was changed by someone else. The latest members are shown.')
        } else {
          loading.error('Failed to remove member')
        }
        await refreshFromSP()
      }
    }

    async function execAddMember(identity) {
      if (isSaving) return
      isSaving = true
      if (addCombo) addCombo.isDisabled = true
      if (addCombo) addCombo.clearSelection()
      const loading = Toast.loading(`Adding ${identity.displayName || identity.email}...`)
      try {
        await addScopeMember(listApi, currentRow, identity)
        loading.success('Member added')
        if (isP4P && siteApi) {
          try {
            await ensureProfile(siteApi, identity)
          } catch (err) {
            console.warn('[ScopesTab.ensureProfile] failed for', identity.email, err)
            Toast.warning(
              `Could not create profile for ${identity.displayName || identity.email}. ` +
              'Try syncing from the People tab.'
            )
          }
        }
        await refreshFromSP()
      } catch (err) {
        console.error('[ScopesTab.addMember] updateItem failed', err)
        if (err?.name === 'ConcurrencyConflict') {
          loading.error('This scope was changed by someone else. The latest members are shown.')
        } else {
          loading.error('Failed to add member')
        }
        await refreshFromSP()
      } finally {
        isSaving = false
        if (addCombo && addCombo.isAlive) addCombo.isDisabled = false
      }
    }

    // ComboBox for adding members (active scopes only)
    let addCombo = null
    if (active) {
      addCombo = new ComboBox(addField, getAddOptions(), {
        allowFiltering: true,
        placeholder: 'Add a member...',
        onSelectHandler: (selection) => {
          if (!selection || !selection.value || isSaving) return
          execAddMember(selection.value)
        },
      })
    }

    // Filter TextInput (active scopes only; read-only view skips the filter)
    let filterInput = null
    if (active) {
      filterInput = new TextInput(filterField, { placeholder: 'Filter by name or email' })
      filterField.subscribe(() => {
        if (memberListEl.isAlive) {
          memberListEl.children = buildMemberRows(getMembers(), false)
        }
      })
    }

    // Initial member display
    const allMembers = getMembers()
    countTextEl.children = [countLabel(allMembers.length)]
    memberListEl.children = buildMemberRows(allMembers, !active)

    // ---- Right pane header ----

    const nameCountRow = new Container(
      [new Text(row.Title, { type: 'h4', class: 'app-scope-detail-name' }), countTextEl],
      { class: 'app-scope-detail-name-row' }
    )

    let actionsEl
    if (isP4P) {
      actionsEl = new Text(
        'Default staffing and capacity scope. It cannot be renamed, disabled or deleted.',
        { type: 'span', class: 'app-scope-p4p-note' }
      )
    } else {
      const renameBtn = new Button('Rename', {
        variant: 'secondary',
        class: 'app-cap-text-btn',
        onClickHandler: () => openRenameDialog(currentRow),
      })

      const disableLabel = active ? 'Disable' : 'Enable'
      const disableEnableBtn = new Button(disableLabel, {
        variant: 'secondary',
        class: 'app-cap-text-btn',
        onClickHandler: active
          ? () => openDisableConfirm(currentRow)
          : async () => {
              disableEnableBtn.isLoading = true
              const loading = Toast.loading('Enabling scope...')
              try {
                await listApi.updateItem(
                  currentRow.Id, { IsActive: 'true' }, currentRow['odata.etag']
                )
                loading.success('Scope enabled')
                await fullRefresh()
              } catch (err) {
                console.error('[ScopesTab.enableScope] updateItem failed', err)
                if (err?.name === 'ConcurrencyConflict') {
                  loading.error('This scope was changed by someone else. Please try again.')
                } else {
                  loading.error('Failed to enable scope')
                }
              } finally {
                if (disableEnableBtn.isAlive) disableEnableBtn.isLoading = false
              }
            },
      })

      const deleteBtn = new Button('Delete', {
        variant: 'danger',
        class: 'app-cap-text-btn',
        onClickHandler: async () => {
          deleteBtn.isLoading = true
          try {
            await openDeleteDialog(currentRow)
          } finally {
            if (deleteBtn.isAlive) deleteBtn.isLoading = false
          }
        },
      })

      actionsEl = new Container([renameBtn, disableEnableBtn, deleteBtn], {
        class: 'app-scope-detail-actions',
      })
    }

    const detailHeader = new Container([nameCountRow, actionsEl], {
      class: 'app-scope-detail-header',
    })

    // ---- Member controls ----

    let memberControls
    if (!active) {
      memberControls = new Container(
        [
          new Text('Enable this scope to change its members.', {
            type: 'p',
            class: 'app-scope-disabled-note',
          }),
          memberListEl,
        ],
        { class: 'app-scope-member-controls' }
      )
    } else {
      const toolbar = new Container([filterInput, addCombo], { class: 'app-scope-card-toolbar' })
      memberControls = new Container([toolbar, memberListEl], { class: 'app-scope-member-controls' })
    }

    if (rightPaneContainer.isAlive) {
      rightPaneContainer.children = [detailHeader, memberControls]
    }
  }

  // -------------------------------------------------------------------------
  // activateScope: select a scope from the left list
  // -------------------------------------------------------------------------

  function activateScope(row) {
    _disposeRightPane()
    selectedId = row.Id
    if (leftListContainer.isAlive) {
      leftListContainer.children = buildLeftList(currentItems)
    }
    buildRightPane(row)
  }

  // -------------------------------------------------------------------------
  // Disable / Delete actions (opened from right pane action buttons)
  // -------------------------------------------------------------------------

  function openDisableConfirm(row) {
    openConfirmDialog({
      heading: `Disable ${row.Title}?`,
      body: 'It disappears from the PM scope dropdowns and its members lose the access it grants. You can enable it again later.',
      confirmLabel: 'Disable',
      onConfirm: async () => {
        confirmDialog.close()
        const loading = Toast.loading('Disabling scope...')
        try {
          await listApi.updateItem(row.Id, { IsActive: 'false' }, row['odata.etag'])
          loading.success('Scope disabled')
          await fullRefresh()
        } catch (err) {
          console.error('[ScopesTab.disableScope] updateItem failed', err)
          if (err?.name === 'ConcurrencyConflict') {
            loading.error('This scope was changed by someone else. Please try again.')
          } else {
            loading.error('Failed to disable scope')
          }
        }
      },
    })
  }

  async function openDeleteDialog(row) {
    if (row.Title === P4P_SCOPE_TITLE) return  // P4P is protected
    let usage
    try {
      usage = await countScopeUsage(siteApi, row.Title)
    } catch (err) {
      console.error('[ScopesTab.openDeleteDialog] countScopeUsage failed', err)
      Toast.error('Could not check scope usage. Try again.')
      return
    }

    const hasUsage = usage.projects > 0 || usage.programs > 0 || usage.proposals > 0

    if (hasUsage) {
      const impactStr = formatImpact(usage)
      openConfirmDialog({
        heading: `Cannot delete ${row.Title}`,
        body:
          `${row.Title} is used by ${impactStr}, so it cannot be deleted. ` +
          'Disable it instead: it disappears from the PM scope dropdowns but existing items keep their value.',
        confirmLabel: 'Disable scope',
        confirmVariant: 'secondary',
        onConfirm: async () => {
          confirmDialog.close()
          const loading = Toast.loading('Disabling scope...')
          try {
            await listApi.updateItem(row.Id, { IsActive: 'false' }, row['odata.etag'])
            loading.success('Scope disabled')
            await fullRefresh()
          } catch (err) {
            console.error('[ScopesTab.disableScope] updateItem failed', err)
            if (err?.name === 'ConcurrencyConflict') {
              loading.error('This scope was changed by someone else. Please try again.')
            } else {
              loading.error('Failed to disable scope')
            }
          }
        },
      })
    } else {
      openConfirmDialog({
        heading: `Delete ${row.Title}?`,
        body: 'This cannot be undone.',
        confirmLabel: 'Delete',
        onConfirm: async () => {
          confirmDialog.close()
          const loading = Toast.loading('Deleting scope...')
          try {
            await listApi.deleteItem(row.Id, row['odata.etag'])
            loading.success('Scope deleted')
            // After delete, fall back to default (P4P)
            selectedId = findDefaultSelectedId(currentItems.filter(r => r.Id !== row.Id))
            await fullRefresh()
          } catch (err) {
            console.error('[ScopesTab.deleteScope] deleteItem failed', err)
            if (err?.name === 'ConcurrencyConflict') {
              loading.error('This scope was changed by someone else. Please try again.')
            } else {
              loading.error('Failed to delete scope')
            }
          }
        },
      })
    }
  }

  // -------------------------------------------------------------------------
  // Full refresh: re-fetch all scope items and rebuild both panes
  // -------------------------------------------------------------------------

  async function fullRefresh() {
    try {
      currentItems = await listApi.getItems()
    } catch (err) {
      console.error('[ScopesTab.fullRefresh] getItems failed', err)
      Toast.error('Failed to reload scopes')
      return
    }

    // Preserve selection; fall back to default if the selected scope was deleted
    let row = currentItems.find(r => r.Id === selectedId) || null
    if (!row) {
      selectedId = findDefaultSelectedId(currentItems)
      row = currentItems.find(r => r.Id === selectedId) || null
    }

    if (leftListContainer.isAlive) {
      leftListContainer.children = buildLeftList(currentItems)
    }

    _disposeRightPane()
    buildRightPane(row)
  }

  // -------------------------------------------------------------------------
  // Initial render
  // -------------------------------------------------------------------------

  leftListContainer.children = buildLeftList(currentItems)
  const initialRow = currentItems.find(r => r.Id === selectedId) || null
  _disposeRightPane()
  buildRightPane(initialRow)

  // -------------------------------------------------------------------------
  // View -- dialogs live in the View so the Router mounts them with the route
  // -------------------------------------------------------------------------

  const view = new View([twoPane, confirmDialog, renameScopeDialog, newScopeDialog])

  return {
    view,
    onActivate: fullRefresh,
  }
}
