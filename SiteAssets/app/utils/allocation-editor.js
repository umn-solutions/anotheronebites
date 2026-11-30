/**
 * Reusable allocation editor dialog.
 *
 * Edits one person's allocation periods on one project. Shared by the project
 * Capacity tab, the profile page, and the admin Capacity tab.
 *
 * HOST CONTRACT
 * =============
 * 1. Create the editor once per host (not per open):
 *      const editor = createAllocationEditor({ siteApi })
 *
 * 2. Include editor.dialog in the route's returned component array so the
 *    Router calls render() on it and mounts it to the DOM (hidden):
 *      return [...otherComponents, editor.dialog]
 *
 * 3. Call editor.open(params) from button click handlers:
 *      editor.open({ project, person, rows: personRows, onSaved: reloadFn })
 *
 * 4. editor.close() closes the dialog programmatically (e.g. on nav cleanup).
 *
 * USAGE EXAMPLE
 * =============
 * const editor = createAllocationEditor({ siteApi })
 * editBtn.onClickHandler = () =>
 *   editor.open({ project, person, rows: normalizedRows, onSaved: reloadData })
 * return [mainContent, editor.dialog]
 *
 * PERIOD SHAPE PASSED TO savePersonProjectPeriods
 * ================================================
 *   { id?: number, startDate: string, endDate: string, percent: number }
 *   - id: undefined for new rows; existing row Id for updates/deletes
 *   - startDate / endDate: ISO 'YYYY-MM-DD' or '' (empty = project bound)
 *   - percent: 5-100 number (percent units); savePersonProjectPeriods stores /100
 *
 * EXISTING ROWS SHAPE (passed to open())
 * =======================================
 *   normalizeAllocation() output: { id, etag, projectUUID, email, displayName,
 *                                   fte (0-1), startDate, endDate, raw }
 */

import {
  Container, Text, Button, FormField, ComboBox, Dialog, Toast, NumberInput, DateInput, CurrentUser,
} from '../libs/nofbiz/nofbiz.base.js'
import { createLabeledField } from './form-helpers.js'
import { validatePeriods, savePersonProjectPeriods, formatDateShort } from './allocations.js'
import { getProjectWindow } from './capacity-calc.js'
import { canEditAllocation } from './access-control.js'
import { ALLOCATION_MIN_PERCENT, ALLOCATION_MAX_PERCENT, ALLOCATION_STEP_PERCENT } from './constants.js'

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Advance an ISO date string by one calendar day (UTC-safe; no DST bugs).
 * Returns '' when isoDate is empty or falsy.
 * @param {string} isoDate - 'YYYY-MM-DD'
 * @returns {string}
 */
function nextDay(isoDate) {
  if (!isoDate) return ''
  const d = new Date(isoDate + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/**
 * Return a valid percent number from a NumberInput FormField value, or '' when
 * the field is empty / NaN (which triggers the 'required' validation error).
 * @param {*} val - FormField.value from a NumberInput
 * @returns {number|string}
 */
function safePercent(val) {
  return (typeof val === 'number' && !isNaN(val) && val > 0) ? val : ''
}

// ---------------------------------------------------------------------------
// createAllocationEditor
// ---------------------------------------------------------------------------

/**
 * Create a reusable allocation editor Dialog.
 *
 * @param {object} opts
 * @param {object} opts.siteApi - SiteApi instance
 * @returns {{ dialog: Dialog, open: Function, close: Function }}
 */
export function createAllocationEditor({ siteApi }) {
  // -------------------------------------------------------------------------
  // Mutable context -- updated on every open()
  // -------------------------------------------------------------------------
  let currentProject = null       // Projects list item
  let currentPerson = null        // { email: string, displayName: string }
  let currentRows = []            // normalizeAllocation() outputs for this person+project
  let currentOnSaved = null       // async callback to reload host data
  let currentProjectWindow = null // { start: string|null, end: string|null }

  // Person-picker config (optional) -- set in open(), null when not provided.
  // Shape: { editable: boolean, options: ComboBoxOptionProps[], rowsForEmail: (email) => rows[] }
  let currentPersonPicker = null

  // FormField for the person ComboBox -- created in open(), disposed on next open().
  let currentPersonField = null

  // Active period field sets -- disposed in open() before creating new ones.
  // Each element: { id?: number, startDateField, endDateField, percentField }
  let currentFieldSets = []

  // Button references for isLoading tracking across async operations.
  // Reassigned in rebuildFooter() and showConfirmRemove().
  let currentSaveBtn = null
  let currentConfirmRemoveBtn = null

  // -------------------------------------------------------------------------
  // Static containers -- created once, referenced in dialog content.
  // Their .children are updated on open() and state transitions without
  // ever replacing the containers themselves.
  // -------------------------------------------------------------------------
  // Person picker (optional): populated when open() receives a personPicker param.
  const personContainer = new Container([], { class: 'app-alloc-editor__person-picker' })
  const infoContainer = new Container([])
  const periodsContainer = new Container([], { class: 'app-alloc-editor__periods' })
  const validationContainer = new Container([], { class: 'app-alloc-editor__validation' })
  // Footer row: left side (remove btn) + right side (cancel + save).
  const actionsRow = new Container([], { class: 'app-alloc-editor__footer' })

  // -------------------------------------------------------------------------
  // Dialog -- created once; host includes it in route return array.
  // -------------------------------------------------------------------------
  const dialog = new Dialog({
    title: 'Edit allocation',
    class: 'app-modal-shell app-modal-shell--create',
    closeOnFocusLoss: false,
    content: [personContainer, infoContainer, periodsContainer, validationContainer, actionsRow],
  })

  // -------------------------------------------------------------------------
  // Field set management
  // -------------------------------------------------------------------------

  /**
   * Dispose all FormFields in currentFieldSets and clear the array.
   * Guards against double-dispose via the isDisposed flag.
   */
  function disposeCurrentFields() {
    for (const fs of currentFieldSets) {
      if (!fs.startDateField.isDisposed) fs.startDateField.dispose()
      if (!fs.endDateField.isDisposed) fs.endDateField.dispose()
      if (!fs.percentField.isDisposed) fs.percentField.dispose()
    }
    currentFieldSets = []
  }

  /** Dispose the person picker FormField if one is active. */
  function disposePersonField() {
    if (currentPersonField && !currentPersonField.isDisposed) {
      currentPersonField.dispose()
    }
    currentPersonField = null
  }

  /**
   * Initialise currentFieldSets from currentRows.
   * When currentRows is non-empty, creates one field set per existing period.
   * When empty, starts with a single blank period at 50%.
   * Subscribes each new field set to live validation.
   * Callers must call disposeCurrentFields() first to avoid leaking old subscribers.
   */
  function initFieldSetsFromRows() {
    if (currentRows.length > 0) {
      currentFieldSets = currentRows.map(r => ({
        id: r.id,
        startDateField: new FormField({ value: r.startDate || '' }),
        endDateField: new FormField({ value: r.endDate || '' }),
        // Convert stored 0-1 FTE fraction to percent units for the NumberInput.
        percentField: new FormField({ value: Math.round(r.fte * 100) }),
      }))
    } else {
      currentFieldSets = [{
        id: undefined,
        startDateField: new FormField({ value: '' }),
        endDateField: new FormField({ value: '' }),
        percentField: new FormField({ value: 50 }),
      }]
    }
    for (const fs of currentFieldSets) {
      subscribeFieldSet(fs)
    }
  }

  /**
   * Build a single period row Container with fresh input components.
   * Inputs MUST be rebuilt fresh each call: SPARC inputs ignore FormField
   * value writes after they have been rendered to the DOM.
   *
   * @param {{ id?: number, startDateField: FormField, endDateField: FormField, percentField: FormField }} fs
   * @param {number} index
   * @returns {Container}
   */
  function buildPeriodRowUI(fs, index) {
    const fromInput = new DateInput(fs.startDateField, {
      format: 'yyyy-mm-dd',
      placeholder: 'Project start',
    })
    const toInput = new DateInput(fs.endDateField, {
      format: 'yyyy-mm-dd',
      placeholder: 'Project end',
    })
    const percentInput = new NumberInput(fs.percentField, {
      min: ALLOCATION_MIN_PERCENT,
      max: ALLOCATION_MAX_PERCENT,
      step: ALLOCATION_STEP_PERCENT,
    })
    const removeBtn = new Button('Remove', {  // item 1: width:auto via CSS; item 4: label kept short
      variant: 'secondary',
      class: 'app-btn-secondary app-alloc-editor__period-remove',
      onClickHandler: () => removePeriod(index),
    })

    return new Container([
      createLabeledField('From', fromInput),
      createLabeledField('To', toInput),
      createLabeledField('Allocation %', percentInput),
      removeBtn,
    ], { class: 'app-alloc-editor__period-row' })
  }

  /**
   * Subscribe a field set to live validation.
   * Checks isDisposed inside the subscriber to prevent stale callbacks after
   * a field set is disposed during a concurrent open() call.
   */
  function subscribeFieldSet(fs) {
    fs.startDateField.subscribe(() => { if (!fs.startDateField.isDisposed) runValidation() })
    fs.endDateField.subscribe(() => { if (!fs.endDateField.isDisposed) runValidation() })
    fs.percentField.subscribe(() => { if (!fs.percentField.isDisposed) runValidation() })
  }

  /** Remove the period at the given index, dispose its fields, then refresh UI. */
  function removePeriod(index) {
    const removed = currentFieldSets.splice(index, 1)
    for (const fs of removed) {
      if (!fs.startDateField.isDisposed) fs.startDateField.dispose()
      if (!fs.endDateField.isDisposed) fs.endDateField.dispose()
      if (!fs.percentField.isDisposed) fs.percentField.dispose()
    }
    // rebuildFooter before runValidation so currentSaveBtn is set before
    // validation tries to toggle its disabled state.
    rebuildPeriodsUI()
    rebuildFooter()
    runValidation()
  }

  /**
   * Compute defaults for a new period to be added after the last existing one.
   * From = day after the last period's endDate (if set); % = last period's %.
   */
  function getAddPeriodDefaults() {
    if (currentFieldSets.length === 0) return { from: '', percent: 50 }
    const last = currentFieldSets[currentFieldSets.length - 1]
    const lastEnd = last.endDateField.value
    const lastPct = last.percentField.value
    return {
      from: lastEnd ? nextDay(lastEnd) : '',
      percent: (typeof lastPct === 'number' && !isNaN(lastPct) && lastPct >= ALLOCATION_MIN_PERCENT)
        ? lastPct
        : 50,
    }
  }

  /**
   * Rebuild periodsContainer.children from currentFieldSets.
   * Always creates fresh input components (SPARC gotcha: inputs ignore field
   * value writes after first render; rebuild via Container.children instead).
   */
  function rebuildPeriodsUI() {
    const addBtn = new Button('Add period', {
      variant: 'secondary',
      class: 'app-btn-secondary app-alloc-editor__add-btn',
      onClickHandler: () => {
        const { from, percent } = getAddPeriodDefaults()
        const newFs = {
          id: undefined,
          startDateField: new FormField({ value: from }),
          endDateField: new FormField({ value: '' }),
          percentField: new FormField({ value: percent }),
        }
        currentFieldSets.push(newFs)
        subscribeFieldSet(newFs)
        // rebuildFooter before runValidation so currentSaveBtn is set.
        rebuildPeriodsUI()
        rebuildFooter()
        runValidation()
      },
    })

    const rows = currentFieldSets.map((fs, i) => buildPeriodRowUI(fs, i))
    periodsContainer.children = [...rows, addBtn]
  }

  // -------------------------------------------------------------------------
  // Validation
  // -------------------------------------------------------------------------

  /** Collect the current period data from all active field sets. */
  function getCurrentPeriods() {
    return currentFieldSets.map(fs => ({
      id: fs.id,
      startDate: fs.startDateField.value || '',
      endDate: fs.endDateField.value || '',
      // safePercent returns '' when the field is empty/NaN, triggering the
      // 'required' error in validatePeriods rather than 'must be at least 5%'.
      percent: safePercent(fs.percentField.value),
    }))
  }

  /**
   * Run validatePeriods against the current form state, update the validation
   * container, and block/unblock the Save button accordingly.
   * Does NOT rebuild input components; only updates the message container.
   *
   * @returns {{ errors: Array, warnings: Array }}
   */
  function runValidation() {
    const periods = getCurrentPeriods()
    const { errors, warnings } = validatePeriods(periods, currentProjectWindow)

    const items = []
    for (const e of errors) {
      // Don't prefix when the message already names its period (e.g. overlap messages)
      const prefix = e.message.startsWith('Period ') ? '' : `Period ${e.index + 1}: `
      items.push(new Text(
        `${prefix}${e.message}`,
        { type: 'p', class: 'app-alloc-editor__error-item' },
      ))
    }
    for (const w of warnings) {
      const prefix = w.message.startsWith('Period ') ? '' : `Period ${w.index + 1}: `
      items.push(new Text(
        `${prefix}${w.message}`,
        { type: 'p', class: 'app-alloc-editor__warning-item' },
      ))
    }
    validationContainer.children = items

    if (currentSaveBtn?.isAlive) {
      currentSaveBtn.isDisabled = errors.length > 0
    }

    return { errors, warnings }
  }

  // -------------------------------------------------------------------------
  // Footer state: normal editor
  // -------------------------------------------------------------------------

  /**
   * Build the normal editor footer.
   * Creates fresh button instances so the old ones can be safely removed by
   * SPARC when actionsRow.children is replaced (remove() clears listeners).
   */
  function rebuildFooter() {
    const hasExistingRows = currentRows.length > 0

    const cancelBtn = new Button('Cancel', {
      variant: 'secondary',
      class: 'app-btn-secondary',
      onClickHandler: () => dialog.close(),
    })

    const saveBtn = new Button('Save', {
      variant: 'primary',
      class: 'app-btn-primary',
      onClickHandler: handleSave,
    })
    currentSaveBtn = saveBtn

    const rightSide = new Container([cancelBtn, saveBtn], {
      class: 'app-alloc-editor__footer-right',
    })

    if (hasExistingRows) {
      const removeBtn = new Button('Remove allocation', {
        variant: 'secondary',
        class: 'app-btn-danger-outline',
        onClickHandler: showConfirmRemove,
      })
      actionsRow.children = [
        new Container([removeBtn], { class: 'app-alloc-editor__footer-left' }),
        rightSide,
      ]
    } else {
      actionsRow.children = [
        new Container([], { class: 'app-alloc-editor__footer-left' }),
        rightSide,
      ]
    }
  }

  // -------------------------------------------------------------------------
  // Footer state: confirm-remove
  // -------------------------------------------------------------------------

  /** Switch the dialog into the remove-all confirmation state. */
  function showConfirmRemove() {
    const name = currentPerson?.displayName || currentPerson?.email || 'this person'
    const title = currentProject?.Title || 'this project'
    const count = currentRows.length

    periodsContainer.children = [
      new Text(
        `Remove all ${count} allocation period${count !== 1 ? 's' : ''} for ${name} on "${title}"?` +
        ' This cannot be undone.',
        { type: 'p', class: 'app-alloc-editor__confirm-text' },
      ),
    ]
    validationContainer.children = []

    const backBtn = new Button('Back', {
      variant: 'secondary',
      class: 'app-btn-secondary',
      onClickHandler: restoreEditorState,
    })

    const confirmBtn = new Button('Remove allocation', {
      variant: 'danger',
      class: 'app-btn-danger-solid',
      onClickHandler: handleRemoveAll,
    })
    currentConfirmRemoveBtn = confirmBtn

    actionsRow.children = [
      new Container([], { class: 'app-alloc-editor__footer-left' }),
      new Container([backBtn, confirmBtn], { class: 'app-alloc-editor__footer-right' }),
    ]
  }

  /** Return to the normal editor state from the confirm-remove state. */
  function restoreEditorState() {
    // rebuildFooter first so currentSaveBtn is assigned before runValidation.
    rebuildPeriodsUI()
    rebuildFooter()
    runValidation()
  }

  // -------------------------------------------------------------------------
  // Async: Save
  // -------------------------------------------------------------------------

  async function handleSave() {
    const { errors } = runValidation()

    if (errors.length > 0) {
      Toast.error('Fix the errors before saving.')
      // Move focus to the first field with an error for accessibility.
      const firstError = errors[0]
      if (firstError != null) {
        const fs = currentFieldSets[firstError.index]
        if (fs) {
          const msg = firstError.message.toLowerCase()
          if (msg.includes('percent') || msg.includes('allocation must') || msg.includes('required')) {
            fs.percentField.focusOnInput?.()
          } else {
            fs.startDateField.focusOnInput?.()
          }
        }
      }
      return
    }

    const user = new CurrentUser()
    const userEmail = user.get('email') || ''
    const accessLevel = user.accessLevel

    if (!canEditAllocation(currentPerson.email, userEmail, accessLevel)) {
      console.warn('[AllocationEditor] save denied: user lacks edit rights', {
        target: currentPerson.email, actor: userEmail,
      })
      Toast.error('You do not have permission to edit this allocation.')
      return
    }

    if (currentSaveBtn?.isAlive) currentSaveBtn.isLoading = true
    const loading = Toast.loading('Saving allocation...')

    try {
      const periods = getCurrentPeriods()
      const actor = { email: userEmail, displayName: user.get('displayName') || '' }

      const result = await savePersonProjectPeriods({
        siteApi,
        projectUUID: currentProject.UUID,
        person: currentPerson,
        periods,
        existingRows: currentRows,
        actor,
      })

      if (result.failures.length > 0) {
        const hasConcurrency = result.failures.some(f => f.err?.name === 'ConcurrencyConflict')
        if (hasConcurrency) {
          loading.error('Someone else changed this allocation. Reload and try again.')
        } else {
          console.error('[AllocationEditor] handleSave: some periods could not be saved', result.failures)
          loading.error(
            'Some periods could not be saved. If this keeps happening, ask an admin to run Setup (new Allocations columns).',
          )
        }
        try {
          await currentOnSaved?.()
        } catch (cbErr) {
          console.error('[AllocationEditor] onSaved callback failed after partial save', cbErr)
        }
        return
      }

      loading.success('Allocation saved.')
      dialog.close()
      try {
        await currentOnSaved?.()
      } catch (cbErr) {
        console.error('[AllocationEditor] onSaved callback failed', cbErr)
      }
    } catch (err) {
      console.error('[AllocationEditor] handleSave: unexpected error', err)
      if (err?.name === 'ConcurrencyConflict') {
        loading.error('Someone else changed this allocation. Reload and try again.')
      } else {
        loading.error(
          'Could not save. If this keeps happening, ask an admin to run Setup (new Allocations columns).',
        )
      }
      try {
        await currentOnSaved?.()
      } catch (cbErr) {
        console.error('[AllocationEditor] onSaved callback failed after error', cbErr)
      }
    } finally {
      if (currentSaveBtn?.isAlive) currentSaveBtn.isLoading = false
    }
  }

  // -------------------------------------------------------------------------
  // Async: Remove all
  // -------------------------------------------------------------------------

  async function handleRemoveAll() {
    const user = new CurrentUser()
    const userEmail = user.get('email') || ''
    const accessLevel = user.accessLevel

    if (!canEditAllocation(currentPerson.email, userEmail, accessLevel)) {
      console.warn('[AllocationEditor] remove denied: user lacks edit rights', {
        target: currentPerson.email, actor: userEmail,
      })
      Toast.error('You do not have permission to edit this allocation.')
      return
    }

    if (currentConfirmRemoveBtn?.isAlive) currentConfirmRemoveBtn.isLoading = true
    const loading = Toast.loading('Removing allocation...')

    try {
      const actor = { email: userEmail, displayName: user.get('displayName') || '' }

      // Empty periods = delete all existing rows (diff logic in savePersonProjectPeriods).
      const result = await savePersonProjectPeriods({
        siteApi,
        projectUUID: currentProject.UUID,
        person: currentPerson,
        periods: [],
        existingRows: currentRows,
        actor,
      })

      if (result.failures.length > 0) {
        console.error('[AllocationEditor] handleRemoveAll: some rows failed to delete', result.failures)
        loading.error('Some periods could not be removed.')
      } else {
        loading.success('Allocation removed.')
        dialog.close()
      }

      try {
        await currentOnSaved?.()
      } catch (cbErr) {
        console.error('[AllocationEditor] onSaved callback failed after remove', cbErr)
      }
    } catch (err) {
      console.error('[AllocationEditor] handleRemoveAll: unexpected error', err)
      loading.error('Failed to remove allocation.')
      try {
        await currentOnSaved?.()
      } catch (cbErr) {
        console.error('[AllocationEditor] onSaved callback failed after remove error', cbErr)
      }
    } finally {
      if (currentConfirmRemoveBtn?.isAlive) currentConfirmRemoveBtn.isLoading = false
    }
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Open the editor targeting a specific person + project.
   *
   * Rebuilds all input components and FormFields from scratch on every call
   * so the dialog always starts with clean state regardless of previous edits.
   * FormFields from the previous open are disposed to clear their subscribers.
   *
   * @param {object} params
   * @param {object} params.project  Projects list item with UUID, Title, StartDate,
   *                                 ExpectedEndDate, CloseDate, Status
   * @param {{ email: string, displayName: string }} params.person  Default person
   *                                 (pre-selected in picker; the only option for
   *                                 non-admins)
   * @param {object[]} params.rows   normalizeAllocation() outputs for params.person
   *                                 on this project (may be empty)
   * @param {Function} params.onSaved  Async callback invoked after every save/remove
   *                                   that changed data, including partial failures,
   *                                   so the host can reload and reflect real state.
   * @param {object}  [params.personPicker]  Optional person-selection config.
   *   When provided, a Person ComboBox appears at the top of the editor.
   *   - editable {boolean}  true = admin ComboBox; false = read-only display
   *   - options  {Array<{label, value: {email, displayName}}>}  All selectable people
   *   - rowsForEmail {(email: string) => object[]}  Returns normalizeAllocation()
   *       outputs for a given person's email (lowercase) on this project so that
   *       picking an existing team member loads their periods for editing.
   *   Without personPicker the editor behaves exactly as before this change.
   */
  function open({ project, person, rows, onSaved, personPicker }) {
    currentProject = project
    currentPerson = person
    currentRows = rows || []
    currentOnSaved = onSaved
    currentPersonPicker = personPicker || null

    const today = new Date().toISOString().split('T')[0]
    currentProjectWindow = getProjectWindow(project, today)

    const startLabel = currentProjectWindow.start
      ? formatDateShort(currentProjectWindow.start)
      : 'no start date'
    const endLabel = currentProjectWindow.end
      ? formatDateShort(currentProjectWindow.end)
      : 'no end date'

    // Dispose previous person field (clears its subscriber).
    disposePersonField()

    // Build person picker container or clear it.
    if (currentPersonPicker) {
      const { editable, options } = currentPersonPicker

      if (editable) {
        // Admin case: editable ComboBox for person selection across the team.
        const personEmailLower = (person.email || '').toLowerCase()
        const defaultOpt = options.find(o => (o.value?.email || '').toLowerCase() === personEmailLower)
          || { label: person.displayName || person.email, value: { email: person.email, displayName: person.displayName || person.email } }

        currentPersonField = new FormField({ value: defaultOpt })

        const personCombo = new ComboBox(currentPersonField, options, {
          allowFiltering: true,
          placeholder: 'Select person',
        })

        currentPersonField.subscribe((opt) => {
          if (currentPersonField.isDisposed) return
          if (!opt || !opt.value?.email) return
          const newEmail = (opt.value.email || '').toLowerCase()
          if (newEmail === (currentPerson.email || '').toLowerCase()) return

          currentPerson = {
            email: opt.value.email,
            displayName: opt.value.displayName || opt.label,
          }
          currentRows = currentPersonPicker.rowsForEmail(newEmail)

          disposeCurrentFields()
          initFieldSetsFromRows()

          rebuildPeriodsUI()
          rebuildFooter()
          runValidation()
        })

        // Rebuild person container with fresh ComboBox (SPARC inputs ignore
        // FormField value writes after render; always rebuild via .children).
        personContainer.children = [
          createLabeledField('Person', personCombo),
        ]
      } else {
        // Non-admin case: plain read-only text prevents keyboard bypass of a
        // disabled ComboBox (typing + ArrowDown + Enter could change the name).
        personContainer.children = [
          createLabeledField('Person', new Container([
            new Text(person.displayName || person.email, { type: 'span', class: 'app-alloc-editor__person-name' }),
            ...(person.email ? [new Text(person.email, { type: 'span', class: 'app-alloc-editor__person-email app-text-muted' })] : []),
          ], { class: 'app-alloc-editor__person-readonly' })),
        ]
      }

      // infoContainer: show project name + window (person shown above).
      infoContainer.children = [
        new Text(
          project.Title,
          { type: 'p', class: 'app-alloc-editor__subtitle' },
        ),
        new Text(
          `Project window: ${startLabel} to ${endLabel}`,
          { type: 'p', class: 'app-alloc-editor__hint' },
        ),
      ]
    } else {
      // No person picker: clear container and use original subtitle behaviour.
      personContainer.children = []

      infoContainer.children = [
        new Text(
          `${person.displayName || person.email} on ${project.Title}`,
          { type: 'p', class: 'app-alloc-editor__subtitle' },
        ),
        new Text(
          `Project window: ${startLabel} to ${endLabel}`,
          { type: 'p', class: 'app-alloc-editor__hint' },
        ),
      ]
    }

    // Dispose previous period field sets (clears subscribers) before creating new ones.
    disposeCurrentFields()
    initFieldSetsFromRows()

    // Build initial UI state.
    rebuildPeriodsUI()
    validationContainer.children = []
    rebuildFooter()
    // Run validation after rebuildFooter (sets currentSaveBtn before we disable it).
    runValidation()

    dialog.open()
  }

  /** Close the dialog programmatically. */
  function close() {
    dialog.close()
  }

  return { dialog, open, close }
}
