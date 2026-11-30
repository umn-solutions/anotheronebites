import {
  View, Container, Text, TextInput, TextArea, DateInput, Button, FormField,
  Dialog, Toast, CurrentUser, ComboBox, Router
} from '../../../libs/nofbiz/nofbiz.base.js'
import { LIST_PROJECTS, LIST_PROJECT_UPDATES, isProjectClosed, PROJECT_STATUS_COMPLETED } from '../../../utils/constants.js'
import { createLabeledField, validatedField } from '../../../utils/form-helpers.js'
import { getFieldHint } from '../../../utils/field-descriptions.js'
import { canPerformAction, canCloseProject } from '../../../utils/access-control.js'
import { styleAfterRender } from '../../../utils/dynamic-style.js'
import { createDeleteAction } from '../../../utils/delete-entity.js'
import { getMondayLabel, UPDATE_TAG_OPTIONS, buildUpdatePayload } from '../../../utils/update-payload-builder.js'

// Tag options for project updates. Stored as a plain string on the update record.
// All existing updates without a Tag field default to 'Update' on display.
const UPDATE_TAGS = UPDATE_TAG_OPTIONS

// Marker colour ramp by entry age index (newest = index 0 gets primary green)
const MARKER_RAMP = ['#00965E', '#39A87B', '#6ABB97', '#8BC8AA', '#8BC8AA']

// Tag-to-CSS-class mapping -- pastel pill colours defined in route.css
const TAG_CLASS = {
  Milestone: 'app-timeline-tag--milestone',
  Risk:      'app-timeline-tag--risk',
  Decision:  'app-timeline-tag--decision',
  Update:    'app-timeline-tag--update',
}

function markerColor(index) {
  return MARKER_RAMP[Math.min(index, MARKER_RAMP.length - 1)]
}


export function createUpdatesTab({ project, updates: initialUpdates, siteApi, uuid, effectiveRole, userEmail, siteAccessLevel, onStatusChange }) {
  let updates = initialUpdates

  // Sort direction
  let sortDirection = 'desc'

  // Filter state
  const updateSearchField = new FormField({ value: '' })
  const dateFromField = new FormField({ value: '' })
  const dateToField = new FormField({ value: '' })

  let searchDebounceTimer = null
  updateSearchField.subscribe(() => {
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = setTimeout(() => refreshTimeline(), 300)
  })
  dateFromField.subscribe(() => refreshTimeline())
  dateToField.subscribe(() => refreshTimeline())

  // -------------------------------------------------------------------
  // Admin delete-update action (LOG-4)
  // One shared dialog serves all timeline entries. setTarget() is called
  // per entry before open() to inject the entry-specific message and handler.
  // Only created for ADMIN users.
  // -------------------------------------------------------------------

  const deleteUpdateAction = siteAccessLevel === 'ADMIN'
    ? createDeleteAction({
        triggerLabel: 'Delete update',
        dialogTitle: 'Delete project update',
        message: '',
        confirmLabel: 'Delete update',
        loadingText: 'Deleting update...',
        successText: 'Update deleted',
        errorText: 'Failed to delete update',
        conflictText: 'This update was modified by another user. Please reload the page.',
        navigateTo: null,
        onSuccess: async () => {
          try {
            updates = await siteApi.list(LIST_PROJECT_UPDATES).getItems({ ProjectUUID: uuid })
            refreshTimeline()
          } catch (err) {
            console.error('[UpdatesTab] failed to refresh timeline after delete', err)
            Toast.warning('Update deleted, but failed to refresh the timeline. Please reload.')
          }
        }
      })
    : null

  // -------------------------------------------------------------------
  // Timeline builder
  // -------------------------------------------------------------------

  function buildUpdateTimeline(updatesList, direction) {
    if (updatesList.length === 0) {
      return [
        new Container([
          new Container([
            new Container([], { class: 'app-empty-state__icon' }),
            new Text('No updates match the current filters.', { type: 'p', class: 'app-empty-state__heading' }),
            new Text('Try adjusting the search or date range.', { type: 'p', class: 'app-empty-state__desc' })
          ], { class: 'app-empty-state' })
        ])
      ]
    }

    const sorted = [...updatesList].sort((a, b) => {
      const diff = new Date(a.UpdateDate) - new Date(b.UpdateDate)
      return direction === 'asc' ? diff : -diff
    })

    return sorted.map((u, idx) => {
      const tag = u.Tag || 'Update'
      const tagClass = TAG_CLASS[tag] || TAG_CLASS.Update
      const color = markerColor(idx)

      // Author display name (never email per data-conventions)
      const submittedBy = typeof u.SubmittedBy === 'object' && u.SubmittedBy !== null
        ? (u.SubmittedBy.displayName || u.SubmittedBy.email || '')
        : String(u.SubmittedBy || '')

      const metaLine = new Container([
        new Text(u.UpdateDate || '', { type: 'span', class: 'app-timeline-meta__date' }),
        new Text(tag, { type: 'span', class: `app-timeline-tag ${tagClass}` }),
        submittedBy ? new Text(`· ${submittedBy}`, { type: 'span', class: 'app-timeline-meta__author' }) : null
      ].filter(Boolean), { class: 'app-timeline-meta' })

      // Admin-only delete button. Each entry captures its own `u` via closure.
      const actionsRow = deleteUpdateAction
        ? new Container([
            new Button('Delete', {
              variant: 'secondary',
              class: 'app-btn-danger-outline app-timeline-delete-btn',
              onClickHandler: () => {
                deleteUpdateAction.setTarget({
                  message: `Delete update "${u.Title || 'Untitled'}" from ${u.UpdateDate}?`,
                  onConfirm: async () => {
                    await siteApi.list(LIST_PROJECT_UPDATES).deleteItem(u.Id, u['odata.etag'])
                  }
                })
                deleteUpdateAction.dialog.open()
              }
            })
          ], { class: 'app-timeline-entry__actions' })
        : null

      const rightColItems = [
        u.Title ? new Text(u.Title, { type: 'h4', class: 'app-timeline-title' }) : null,
        metaLine,
        u.Description ? new Text(u.Description, { type: 'p', class: 'app-timeline-desc' }) : null,
        // Legacy: some entries may have an ExpectedEndDate recorded before LOG-3.
        u.ExpectedEndDate ? new Container([
          new Text('Est. end date', { type: 'span', class: 'app-timeline-section__label' }),
          new Text(u.ExpectedEndDate, { type: 'span', class: 'app-timeline-end-date' })
        ], { class: 'app-timeline-end' }) : null,
        actionsRow
      ].filter(Boolean)

      const rightCol = new Container(rightColItems, { class: 'app-timeline-entry__right' })

      return new Container([
        styleAfterRender(new Container([], { class: 'app-timeline-entry__left' }), { '--marker-color': color }),
        rightCol
      ], { class: 'app-timeline-entry' })
    })
  }

  function getFilteredUpdates(updatesList) {
    let filtered = updatesList

    const query = updateSearchField.value.trim().toLowerCase()
    if (query) {
      filtered = filtered.filter(u => {
        const haystack = [u.Title, u.Description]
          .map(s => (s || '').toLowerCase())
          .join(' ')
        return haystack.includes(query)
      })
    }

    const from = dateFromField.value
    if (from) {
      filtered = filtered.filter(u => u.UpdateDate >= from)
    }

    const to = dateToField.value
    if (to) {
      filtered = filtered.filter(u => u.UpdateDate <= to)
    }

    return filtered
  }

  function refreshTimeline() {
    const filtered = getFilteredUpdates(updates)
    const totalShown = filtered.length
    const totalAll = updates.length
    headingMetaText.children = [`${totalShown} of ${totalAll} shown`]
    updatesContainer.children = buildUpdateTimeline(filtered, sortDirection)
  }

  // -------------------------------------------------------------------
  // Updates card content
  // -------------------------------------------------------------------

  const headingMetaText = new Text(`${updates.length} of ${updates.length} shown`, {
    type: 'span',
    class: 'app-section-card__meta'
  })

  const updatesContainer = new Container(
    buildUpdateTimeline(updates, sortDirection),
    { class: 'app-timeline-list' }
  )

  const canAddUpdate = canPerformAction(effectiveRole, 'addUpdate')
  const isClosed = isProjectClosed(project)

  // -------------------------------------------------------------------
  // New Update dialog (LOG-1 + LOG-2 + LOG-3)
  //
  // Only built when the user can post updates and the project is open.
  // When neither condition holds, an empty placeholder dialog is used so
  // the caller's return array stays valid (no null check needed there).
  // Not building the inputs when they cannot be used also prevents Tab
  // from reaching hidden form fields on read-only or closed projects.
  // -------------------------------------------------------------------

  let newUpdateDialog

  if (canAddUpdate && !isClosed) {
    const updateTitleField = new FormField({ value: '', validatorCallback: v => typeof v === 'string' && v.trim().length > 0 })
    const descriptionField = new FormField({ value: '', validatorCallback: v => typeof v === 'string' && v.trim().length > 0 })
    const updateTagField = new FormField({ value: 'Update' })

    // Error summary box shown at the top of the dialog when submit fails.
    // Hidden automatically via CSS :empty when it has no children.
    const errorSummary = new Container([], { class: 'app-form-error-summary' })

    // Mutable validatedField refs -- reassigned by buildDialogInputs() on each open.
    let titleVF, descVF, tagVF

    // Container that holds the input group; rebuilt on each open via .children setter.
    const inputsContainer = new Container([])

    /**
     * Reset FormField values to defaults and rebuild the DOM input components fresh.
     * Called each time the New update dialog opens so the DOM always shows current
     * defaults, not whatever the user typed or selected in a previous session.
     */
    function buildDialogInputs() {
      updateTitleField.value = getMondayLabel()
      descriptionField.value = ''
      updateTagField.value = 'Update'
      errorSummary.children = []
      titleVF = validatedField('Title', new TextInput(updateTitleField, { placeholder: 'Short headline' }), true, getFieldHint('project.log', 'updateTitle'))
      descVF  = validatedField('Description', new TextArea(descriptionField, { placeholder: 'Describe what changed...', rows: 5 }), true, getFieldHint('project.log', 'updateDescription'))
      tagVF   = validatedField('Tag', new ComboBox(updateTagField, UPDATE_TAGS, { allowFiltering: false }), false, getFieldHint('project.log', 'tag'))
      inputsContainer.children = [titleVF.node, descVF.node, tagVF.node]
    }

    // Build once at construction so dialog renders with valid child refs on first open.
    buildDialogInputs()

    function clearUpdateErrors() {
      errorSummary.children = []
      if (titleVF) titleVF.setError(null)
      if (descVF) descVF.setError(null)
    }

    const cancelUpdateBtn = new Button('Cancel', {
      variant: 'secondary',
      class: 'app-btn-secondary',
      onClickHandler: () => newUpdateDialog.close()
    })

    const submitUpdateBtn = new Button('Post update', {
      variant: 'primary',
      class: 'app-btn-primary',
      onClickHandler: async () => {
        clearUpdateErrors()
        const errs = []
        if (!updateTitleField.value?.trim()) { titleVF.setError('Required.'); errs.push('Title is required') } else titleVF.setError(null)
        if (!descriptionField.value?.trim()) { descVF.setError('Required.'); errs.push('A description is required') } else descVF.setError(null)

        if (errs.length) {
          errorSummary.children = [
            new Text(errs.length === 1 ? '1 field needs attention' : `${errs.length} fields need attention`, { type: 'p', class: 'app-form-error-summary__title' }),
            new Text(errs.join(' · '), { type: 'p', class: 'app-form-error-summary__detail' })
          ]
          return
        }

        submitUpdateBtn.isLoading = true
        const loading = Toast.loading('Posting update...')
        try {
          // Guard: re-fetch the project to ensure it has not been closed by another
          // user while this dialog was open. Refuse to post on a closed project.
          const freshCheck = await siteApi.list(LIST_PROJECTS).getItemByUUID(uuid)
          if (freshCheck && freshCheck[0] && isProjectClosed(freshCheck[0])) {
            loading.error('This project has been closed. Reload the page to see the latest state.')
            return
          }

          const currentUser = new CurrentUser()
          const tagVal = typeof updateTagField.value === 'object'
            ? (updateTagField.value.value || 'Update')
            : (updateTagField.value || 'Update')
          const updatePayload = buildUpdatePayload({
            projectUuid: uuid,
            updateDate: new Date().toISOString().split('T')[0],
            title: updateTitleField.value,
            tag: tagVal,
            description: descriptionField.value,
            submittedBy: { email: currentUser.get('email'), displayName: currentUser.get('displayName') },
          })
          await siteApi.list(LIST_PROJECT_UPDATES).createItem(updatePayload)
          loading.success('Update posted')
          newUpdateDialog.close()
          updates = await siteApi.list(LIST_PROJECT_UPDATES).getItems({ ProjectUUID: uuid })
          refreshTimeline()
        } catch (err) {
          console.error('[UpdatesTab] post update:', err)
          loading.error('Failed to post update')
        } finally {
          if (submitUpdateBtn.isAlive) submitUpdateBtn.isLoading = false
        }
      }
    })

    newUpdateDialog = new Dialog({
      closeOnFocusLoss: false,
      class: 'app-modal-shell app-modal-shell--create',
      title: 'New update',
      onCloseHandler: () => {
        // Clear error summary on close; fresh inputs are built on the next open.
        errorSummary.children = []
      },
      content: [
        errorSummary,
        inputsContainer,
        new Container([cancelUpdateBtn, submitUpdateBtn], { class: 'app-modal-actions' })
      ]
    })
  } else {
    // Empty placeholder -- no interactive content, so Tab cannot navigate into it
    // when the dialog is hidden. Always non-null so the caller's return array is valid.
    newUpdateDialog = new Dialog({
      closeOnFocusLoss: false,
      class: 'app-modal-shell app-modal-shell--create',
      title: 'New update',
      content: [],
    })
  }

  // -------------------------------------------------------------------
  // Close Project dialog (open projects) and Reopen dialog (closed projects)
  // -------------------------------------------------------------------

  const canClose = canCloseProject(project, userEmail, siteAccessLevel)
  const canReopen = siteAccessLevel === 'ADMIN'

  let closeDialog = null
  let closeProjectBtn = null

  if (!isClosed && canClose) {
    const closeDateField = new FormField({ value: new Date().toISOString().split('T')[0] })

    const confirmCloseBtn = new Button('Close project', {
      variant: 'danger',
      class: 'app-btn-danger-solid',
      onClickHandler: async () => {
        const closeDate = closeDateField.value
        if (!closeDate) {
          Toast.error('Close date is required')
          return
        }
        confirmCloseBtn.isLoading = true
        const loading = Toast.loading('Closing project...')
        try {
          await siteApi.list(LIST_PROJECTS).updateItem(
            project.Id,
            { Status: PROJECT_STATUS_COMPLETED, CloseDate: closeDate },
            project['odata.etag']
          )
          loading.success('Project closed')
          closeDialog.close()
          // Re-run the route: reconstructs tabs with correct disabled/enabled states
          Router.navigateTo('projects/detail', { query: { uuid } })
        } catch (err) {
          console.error('[UpdatesTab] close project:', err)
          loading.error('Failed to close project')
        } finally {
          if (confirmCloseBtn.isAlive) confirmCloseBtn.isLoading = false
        }
      }
    })

    const cancelCloseBtn = new Button('Cancel', {
      variant: 'secondary',
      class: 'app-btn-secondary',
      onClickHandler: () => closeDialog.close()
    })

    closeDialog = new Dialog({
      closeOnFocusLoss: false,
      class: 'app-modal-shell app-modal-shell--danger',
      title: `Close "${project.Title}"`,
      content: [
        new Text(
          `Closing this project marks it as Completed and records the close date. The Edit tab will become read-only and the Project Review tab will unlock. Closure can be reversed by an admin via the Reopen action.`,
          { type: 'p' }
        ),
        createLabeledField('Close Date', new Container([
          new DateInput(closeDateField, { format: 'yyyy-mm-dd' })
        ], { class: 'app-close-date-field' }), false, getFieldHint('project.log', 'closeDate')),
        new Container([cancelCloseBtn, confirmCloseBtn], { class: 'app-modal-actions' })
      ]
    })

    closeProjectBtn = new Button('Close project', {
      variant: 'secondary',
      class: 'app-btn-danger-outline',
      onClickHandler: () => closeDialog.open()
    })
  }

  // -------------------------------------------------------------------
  // Reopen dialog (ADMIN only, closed projects)
  // -------------------------------------------------------------------

  let reopenDialog = null
  let reopenProjectBtn = null

  if (isClosed && canReopen) {
    const confirmReopenBtn = new Button('Reopen project', {
      variant: 'primary',
      class: 'app-btn-primary',
      onClickHandler: async () => {
        confirmReopenBtn.isLoading = true
        const loading = Toast.loading('Reopening project...')
        try {
          await siteApi.list(LIST_PROJECTS).updateItem(
            project.Id,
            { Status: 'In Progress', CloseDate: '' },
            project['odata.etag']
          )
          loading.success('Project reopened')
          reopenDialog.close()
          // Re-run the route: reconstructs tabs with correct disabled/enabled states
          Router.navigateTo('projects/detail', { query: { uuid } })
        } catch (err) {
          console.error('[UpdatesTab] reopen project:', err)
          loading.error('Failed to reopen project')
        } finally {
          if (confirmReopenBtn.isAlive) confirmReopenBtn.isLoading = false
        }
      }
    })

    const cancelReopenBtn = new Button('Cancel', {
      variant: 'secondary',
      class: 'app-btn-secondary',
      onClickHandler: () => reopenDialog.close()
    })

    reopenDialog = new Dialog({
      closeOnFocusLoss: false,
      class: 'app-modal-shell',
      title: `Reopen "${project.Title}"`,
      content: [
        new Text(
          `Reopening the project will set the status back to "In Progress" and clear the close date. Review data (NPS Score, Comments) is preserved. The Edit tab will become editable again and the Project Review tab will be locked.`,
          { type: 'p' }
        ),
        new Container([cancelReopenBtn, confirmReopenBtn], { class: 'app-modal-actions' })
      ]
    })

    reopenProjectBtn = new Button('Reopen project', {
      variant: 'secondary',
      class: 'app-btn-secondary',
      onClickHandler: () => reopenDialog.open()
    })
  }

  // -------------------------------------------------------------------
  // New Update button (hidden when project is closed)
  // Rebuilds dialog inputs on each click so the DOM is always fresh.
  // -------------------------------------------------------------------

  const newUpdateBtn = canAddUpdate && !isClosed
    ? new Button('New update', {
        variant: 'primary',
        class: 'app-btn-primary',
        onClickHandler: () => {
          buildDialogInputs()
          newUpdateDialog.open()
        }
      })
    : null

  // -------------------------------------------------------------------
  // Sort toggle
  // -------------------------------------------------------------------

  const sortBtn = new Button('Newest first', {
    variant: 'secondary',
    class: 'app-btn-secondary app-sort-toggle',
    onClickHandler: () => {
      sortDirection = sortDirection === 'desc' ? 'asc' : 'desc'
      sortBtn.children = [new Text(sortDirection === 'desc' ? 'Newest first' : 'Oldest first')]
      refreshTimeline()
    }
  })

  // -------------------------------------------------------------------
  // Filter toolbar (plain card -- no left accent)
  // -------------------------------------------------------------------

  const toolbarRight = [sortBtn]
  if (newUpdateBtn) toolbarRight.push(newUpdateBtn)
  if (closeProjectBtn) toolbarRight.push(closeProjectBtn)
  if (reopenProjectBtn) toolbarRight.push(reopenProjectBtn)

  const toolbar = new Container([
    new Container([
      createLabeledField('Search', new TextInput(updateSearchField, { placeholder: 'Search updates...' }))
    ], { class: 'app-updates-toolbar__search' }),
    createLabeledField('From', new DateInput(dateFromField, { format: 'yyyy-mm-dd' })),
    createLabeledField('To', new DateInput(dateToField, { format: 'yyyy-mm-dd' })),
    new Container([], { class: 'app-updates-toolbar__divider' }),
    new Container(toolbarRight, { class: 'app-updates-toolbar__actions' })
  ], { class: 'app-updates-toolbar' })

  // -------------------------------------------------------------------
  // Updates card (heading + count + timeline)
  // -------------------------------------------------------------------

  const updatesCard = new Container([
    new Container([
      new Text('Updates', { type: 'h3', class: 'app-section-card__heading' }),
      headingMetaText
    ], { class: 'app-section-card__heading-row app-updates-card__heading' }),
    updatesContainer
  ], { class: 'app-section-card app-updates-card' })

  const updatesTab = new View([
    toolbar,
    updatesCard
  ], { class: 'app-updates-tab' })

  return {
    view: updatesTab,
    dialog: newUpdateDialog,
    closeDialog,
    reopenDialog,
    deleteUpdateDialog: deleteUpdateAction?.dialog || null
  }
}
