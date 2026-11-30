import {
  View, Container, Text, TextInput, Button, FormField, Toast, Dialog, ComboBox,
} from '../../../libs/nofbiz/nofbiz.base.js'
import { P4P_SCOPE_TITLE } from '../../../utils/constants.js'
import { ensureProfile } from '../../../utils/profiles.js'
import { addScopeMember, removeScopeMember } from '../../../utils/scopes.js'
import { buildPersonIdentity } from '../../../utils/person-identity.js'

/**
 * Build the Scopes admin tab.
 *
 * Returns `{ view, onActivate }`. Wire `onActivate` in the route's onRefreshHandler
 * for the 'scopes' view so the list stays fresh when the user switches tabs.
 *
 * @param {object} opts
 * @param {object} opts.listApi     - ListApi for the Scopes list
 * @param {object[]} opts.scopeItems - Initial Scopes rows (active + inactive)
 * @param {Array<{ label: string, value: { email: string, displayName: string } }>} opts.memberOptions
 * @param {object} opts.siteApi
 * @returns {{ view: View, onActivate: function }}
 */
export function createScopesTab({ listApi, scopeItems, memberOptions = [], siteApi }) {
  let currentItems = scopeItems.slice()

  // Container whose children are rebuilt on each full refresh
  const listContainer = new Container([], { class: 'app-scopes-list' })

  // -------------------------------------------------------------------------
  // Shared confirm Dialog (re-used for remove-member and disable-scope actions)
  // Its content is rebuilt per open via a Container children setter.
  // -------------------------------------------------------------------------
  const confirmContentContainer = new Container([], { class: 'app-modal-body' })

  const confirmDialog = new Dialog({
    title: 'Please confirm',
    class: 'app-modal-shell app-modal-shell--danger',
    closeOnFocusLoss: false,
    content: [confirmContentContainer],
  })

  /**
   * Open the shared confirm dialog with custom heading, body, and action.
   * @param {{ heading: string, body: string, confirmLabel: string, onConfirm: function }} opts
   */
  function openConfirmDialog({ heading, body, confirmLabel, onConfirm }) {
    const cancelBtn = new Button('Cancel', {
      variant: 'secondary',
      onClickHandler: () => confirmDialog.close(),
    })
    const actionBtn = new Button(confirmLabel, {
      variant: 'danger',
      class: 'app-btn-danger-solid',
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
  const newScopeCancelBtn = new Button('Cancel', { variant: 'secondary' })
  const newScopeCreateBtn = new Button('Create scope', { variant: 'primary' })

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
    const existing = currentItems.find(s => s.Title.toLowerCase() === trimmed.toLowerCase())
    if (existing) {
      const isDisabled = existing.IsActive === false || existing.IsActive === 'false'
      const suffix = isDisabled ? ' Enable it in Disabled scopes below.' : ''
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
      await fullRefresh()
    } catch (err) {
      console.error('[ScopesTab.createScope] createItem failed', err)
      loading.error('Failed to create scope')
    } finally {
      if (newScopeCreateBtn.isAlive) newScopeCreateBtn.isLoading = false
    }
  }

  const newScopeDialog = new Dialog({
    title: 'New scope',
    closeOnFocusLoss: false,
    content: [
      newScopeInput,
      new Container([newScopeCancelBtn, newScopeCreateBtn], { class: 'app-modal-actions' }),
    ],
  })

  // -------------------------------------------------------------------------
  // Full refresh: re-fetches all scope items and rebuilds the entire list.
  // Called after: create, disable, enable.
  // -------------------------------------------------------------------------
  async function fullRefresh() {
    try {
      currentItems = await listApi.getItems()
    } catch (err) {
      console.error('[ScopesTab.fullRefresh] getItems failed', err)
      Toast.error('Failed to reload scopes')
      return
    }
    if (!listContainer.isAlive) return
    listContainer.children = buildListChildren(currentItems)
  }

  // -------------------------------------------------------------------------
  // List builder
  // -------------------------------------------------------------------------
  function buildListChildren(items) {
    const active = items.filter(s => s.IsActive === true || s.IsActive === 'true')
    const inactive = items.filter(s => s.IsActive !== true && s.IsActive !== 'true')

    // P4P first among active scopes
    const p4p = active.find(s => s.Title === P4P_SCOPE_TITLE)
    const others = active.filter(s => s.Title !== P4P_SCOPE_TITLE)
    const orderedActive = p4p ? [p4p, ...others] : others

    const children = []

    if (orderedActive.length === 0) {
      children.push(
        new Container([
          new Text('No active scopes', { type: 'p', class: 'app-empty-state__heading' }),
          new Text('Use the New scope button to create one.', { type: 'p', class: 'app-empty-state__desc' }),
        ], { class: 'app-empty-state' })
      )
    } else {
      children.push(...orderedActive.map(s => buildScopeCard(s)))
    }

    if (inactive.length > 0) {
      children.push(buildDisabledSection(inactive))
    }

    return children
  }

  // -------------------------------------------------------------------------
  // Scope card: handles its own member list refresh without touching other cards
  // -------------------------------------------------------------------------
  function buildScopeCard(row) {
    let currentRow = row
    let isSaving = false
    let cardContainer = null
    const isP4P = row.Title === P4P_SCOPE_TITLE

    // Filter field (owned by us; survives member-list rebuilds within this card)
    const filterField = new FormField({ value: '' })
    const addField = new FormField({ value: null })

    // Sub-components updated in-place (not by rebuilding the whole card)
    const countTextEl = new Text('', { type: 'span', class: 'app-scope-member-count' })
    const memberListContainer = new Container([], { class: 'app-scope-member-list' })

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

    function buildMemberRows(members) {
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
          onClickHandler: () => { filterField.value = '' },
        })
        return [
          new Container([
            new Text('No members match', { type: 'p', class: 'app-empty-state__heading' }),
            clearBtn,
          ], { class: 'app-empty-state app-empty-state--compact' }),
        ]
      }
      if (filtered.length === 0) {
        return [
          new Container([
            new Text('No members yet', { type: 'p', class: 'app-empty-state__heading' }),
            new Text('Use Add a member above to add people from the platform groups.', {
              type: 'p', class: 'app-empty-state__desc',
            }),
          ], { class: 'app-empty-state app-empty-state--compact' }),
        ]
      }

      const sorted = [...filtered].sort((a, b) =>
        (a.displayName || '').localeCompare(b.displayName || '')
      )
      return sorted.map(member => {
        const removeBtn = new Button('Remove', {
          variant: 'secondary',
          class: 'app-btn-danger-outline app-btn-danger-outline--row',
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
        const identity = buildPersonIdentity({
          displayName: member.displayName,
          email: member.email,
        })
        return new Container([identity, removeBtn], { class: 'app-scope-member-row' })
      })
    }

    function refreshCardContent() {
      if (!cardContainer || !cardContainer.isAlive) return
      const all = getMembers()
      countTextEl.children = [`${all.length} ${all.length === 1 ? 'member' : 'members'}`]
      memberListContainer.children = buildMemberRows(all)
      addCombo.dataset = getAddOptions()
    }

    async function refreshCardFromSP() {
      try {
        const freshItems = await listApi.getItems()
        const freshRow = freshItems.find(r => r.Id === currentRow.Id)
        if (freshRow) currentRow = freshRow
      } catch (err) {
        console.error('[ScopesTab.refreshCardFromSP] getItems failed', err)
        Toast.error('Failed to reload scope')
      }
      refreshCardContent()
    }

    async function execRemoveMember(member) {
      const loading = Toast.loading(`Removing ${member.displayName || member.email}...`)
      try {
        await removeScopeMember(listApi, currentRow, member.email)
        loading.success('Member removed')
        await refreshCardFromSP()
      } catch (err) {
        console.error('[ScopesTab.removeMember] updateItem failed', err)
        if (err?.name === 'ConcurrencyConflict') {
          loading.error('This scope was changed by someone else. The latest members are shown.')
        } else {
          loading.error('Failed to remove member')
        }
        await refreshCardFromSP()
      }
    }

    async function execAddMember(identity) {
      if (isSaving) return
      isSaving = true
      addCombo.isDisabled = true
      addCombo.clearSelection()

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

        await refreshCardFromSP()
      } catch (err) {
        console.error('[ScopesTab.addMember] updateItem failed', err)
        if (err?.name === 'ConcurrencyConflict') {
          loading.error('This scope was changed by someone else. The latest members are shown.')
        } else {
          loading.error('Failed to add member')
        }
        await refreshCardFromSP()
      } finally {
        isSaving = false
        if (addCombo.isAlive) addCombo.isDisabled = false
      }
    }

    // ComboBox for adding members
    const addCombo = new ComboBox(addField, getAddOptions(), {
      allowFiltering: true,
      placeholder: 'Add a member...',
      onSelectHandler: (selection) => {
        if (!selection || !selection.value || isSaving) return
        execAddMember(selection.value)
      },
    })

    // Filter TextInput
    const filterInput = new TextInput(filterField, { placeholder: 'Filter by name or email' })
    filterField.subscribe(() => {
      if (cardContainer && cardContainer.isAlive) refreshCardContent()
    })

    // Initialize member list display
    const allMembers = getMembers()
    countTextEl.children = [`${allMembers.length} ${allMembers.length === 1 ? 'member' : 'members'}`]
    memberListContainer.children = buildMemberRows(allMembers)

    // ---- Card header ----
    const cardHeaderLeft = new Container(
      [new Text(row.Title, { type: 'h4', class: 'app-scope-name' }), countTextEl],
      { class: 'app-scope-card-header-left' }
    )

    let cardHeaderRight
    if (isP4P) {
      cardHeaderRight = new Text(
        'Default staffing and capacity scope. It cannot be disabled.',
        { type: 'span', class: 'app-scope-p4p-note' }
      )
    } else {
      cardHeaderRight = new Button('Disable', {
        variant: 'secondary',
        class: 'app-admin-disable-btn',
        onClickHandler: () => {
          openConfirmDialog({
            heading: `Disable ${currentRow.Title}?`,
            body: 'It disappears from the PM scope dropdowns and its members lose the access it grants. You can enable it again later.',
            confirmLabel: 'Disable',
            onConfirm: async () => {
              confirmDialog.close()
              const loading = Toast.loading('Disabling scope...')
              try {
                await listApi.updateItem(currentRow.Id, { IsActive: 'false' }, currentRow['odata.etag'])
                loading.success('Scope disabled')
                await fullRefresh()
              } catch (err) {
                console.error('[ScopesTab.disableScope] updateItem failed', err)
                loading.error('Failed to disable scope')
              }
            },
          })
        },
      })
    }

    const cardHeader = new Container([cardHeaderLeft, cardHeaderRight], { class: 'app-scope-card-header' })
    const toolbar = new Container([filterInput, addCombo], { class: 'app-scope-card-toolbar' })

    cardContainer = new Container([cardHeader, toolbar, memberListContainer], { class: 'app-scope-card' })
    return cardContainer
  }

  // -------------------------------------------------------------------------
  // Disabled scopes section
  // -------------------------------------------------------------------------
  function buildDisabledSection(inactive) {
    const rows = inactive.map(row => {
      const memberCount = Array.isArray(row.Members) ? row.Members.length : 0
      const countLabel = `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
      const enableBtn = new Button('Enable', {
        variant: 'secondary',
        class: 'app-admin-enable-btn',
        onClickHandler: async () => {
          enableBtn.isLoading = true
          const loading = Toast.loading('Enabling scope...')
          try {
            await listApi.updateItem(row.Id, { IsActive: 'true' }, row['odata.etag'])
            loading.success('Scope enabled')
            await fullRefresh()
          } catch (err) {
            console.error('[ScopesTab.enableScope] updateItem failed', err)
            loading.error('Failed to enable scope')
          } finally {
            if (enableBtn.isAlive) enableBtn.isLoading = false
          }
        },
      })
      return new Container([
        new Container([
          new Text(row.Title, { type: 'span', class: 'app-scope-disabled-name' }),
          new Text(countLabel, { type: 'span', class: 'app-scope-disabled-count' }),
        ], { class: 'app-scope-disabled-name-group' }),
        enableBtn,
      ], { class: 'app-scope-disabled-row' })
    })

    return new Container([
      new Text('Disabled scopes', { type: 'h5', class: 'app-scope-disabled-heading' }),
      ...rows,
    ], { class: 'app-scope-disabled-section' })
  }

  // -------------------------------------------------------------------------
  // Initial render
  // -------------------------------------------------------------------------
  listContainer.children = buildListChildren(currentItems)

  // ---- Page header ----
  const newScopeBtn = new Button('New scope', {
    variant: 'primary',
    onClickHandler: () => newScopeDialog.open(),
  })

  const tabHeader = new Container([
    new Container([
      new Text('Scopes', { type: 'h3', class: 'app-section-heading' }),
      new Text(
        'People in a scope can see public projects tagged with it. P4P members see every project except confidential ones.',
        { type: 'p', class: 'app-scope-tab-desc' }
      ),
    ], { class: 'app-scope-tab-header-left' }),
    newScopeBtn,
  ], { class: 'app-scope-tab-header' })

  // Dialogs live in the View so the Router mounts them with the route
  // (a standalone render() before the route exists leaves them detached).
  const view = new View([tabHeader, listContainer, confirmDialog, newScopeDialog])

  return {
    view,
    onActivate: fullRefresh,
  }
}
