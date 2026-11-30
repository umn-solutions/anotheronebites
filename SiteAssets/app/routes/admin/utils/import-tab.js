import {
  Container, Text, Button, View, Toast, Dialog, SystemError
} from '../../../libs/nofbiz/nofbiz.base.js'
import { parseXLSX, loadFromFile } from '../../../libs/nofbiz/nofbiz.excelparser.js'
import { validateImportFile } from './import-validator.js'
import { exportImportTemplate, writeAndDownload, IMPORT_MAX_PROJECTS, IMPORT_MAX_UPDATES } from '../../../utils/export-excel.js'
import { buildProjectPayload, buildProjectUpdatePayload } from '../../../utils/project-payload-builder.js'
import { buildUpdatePayload } from '../../../utils/update-payload-builder.js'
import { LIST_PROJECTS, LIST_PROJECT_UPDATES, P4P_SCOPE_TITLE } from '../../../utils/constants.js'
import { getPlatformMemberOptions } from '../../../utils/members.js'

const CONCURRENCY_LIMIT = 3
const IMPORT_MAX_FILE_SIZE_MB = 5
const IMPORT_MAX_FILE_SIZE_BYTES = IMPORT_MAX_FILE_SIZE_MB * 1024 * 1024

// ---------------------------------------------------------------------------
// Concurrency limiter
// ---------------------------------------------------------------------------

/**
 * Run an array of zero-argument async task functions with at most `limit` running
 * in parallel. Returns an array of settled results in input order.
 *
 * @param {Array<() => Promise<unknown>>} taskFns
 * @param {number} limit
 * @returns {Promise<Array<{ ok: boolean, value?: unknown, error?: unknown }>>}
 */
async function runConcurrent(taskFns, limit) {
  const results = new Array(taskFns.length)
  let nextIdx = 0

  async function worker() {
    while (nextIdx < taskFns.length) {
      const i = nextIdx++
      try {
        results[i] = { ok: true, value: await taskFns[i]() }
      } catch (err) {
        results[i] = { ok: false, error: err }
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, taskFns.length) }, worker)
  await Promise.all(workers)
  return results
}

// ---------------------------------------------------------------------------
// Preview table renderer
// ---------------------------------------------------------------------------

/**
 * Build a preview table Container from an array of validated row descriptors.
 * Handles statuses: Ready (create), Update, No changes, Error, Skipped.
 *
 * @param {Array<{ sheet: string, rowNum: number, name: string, status: string, message: string }>} previewRows
 * @param {{ createCount: number, updateCount: number, unchangedCount: number }} counts
 * @returns {Container}
 */
function buildPreviewTable(previewRows, counts) {
  const errorCount = previewRows.filter(r => r.status === 'Error').length

  const headerRow = new Container([
    new Text('Sheet', { type: 'span', role: 'columnheader', class: 'app-import-th' }),
    new Text('Row', { type: 'span', role: 'columnheader', class: 'app-import-th app-import-th--narrow' }),
    new Text('Name', { type: 'span', role: 'columnheader', class: 'app-import-th app-import-th--wide' }),
    new Text('Status', { type: 'span', role: 'columnheader', class: 'app-import-th app-import-th--narrow' }),
    new Text('Details', { type: 'span', role: 'columnheader', class: 'app-import-th app-import-th--issue' }),
  ], { class: 'app-import-tr app-import-tr--head', role: 'row' })

  const dataRows = previewRows.map(row => {
    const statusClass = row.status === 'Error'
      ? 'app-import-status--error'
      : row.status === 'Skipped' || row.status === 'No changes'
        ? 'app-import-status--skipped'
        : row.status === 'Update'
          ? 'app-import-status--update'
          : 'app-import-status--ready'

    return new Container([
      new Text(row.sheet, { type: 'span', role: 'cell', class: 'app-import-td' }),
      new Text(String(row.rowNum), { type: 'span', role: 'cell', class: 'app-import-td app-import-td--narrow' }),
      new Text(row.name || '', { type: 'span', role: 'cell', class: 'app-import-td app-import-td--wide' }),
      new Text(row.status, { type: 'span', role: 'cell', class: `app-import-td app-import-td--narrow ${statusClass}` }),
      new Text(row.message || '', { type: 'span', role: 'cell', class: 'app-import-td app-import-td--issue' }),
    ], { class: row.status === 'Error' ? 'app-import-tr app-import-row--error' : 'app-import-tr', role: 'row' })
  })

  const summaryParts = []
  if (counts.createCount > 0) summaryParts.push(`${counts.createCount} to create`)
  if (counts.updateCount > 0) summaryParts.push(`${counts.updateCount} to update`)
  if (counts.unchangedCount > 0) summaryParts.push(`${counts.unchangedCount} unchanged`)
  if (errorCount > 0) summaryParts.push(`${errorCount} with errors`)
  const summary = summaryParts.length > 0 ? summaryParts.join(', ') : 'No actionable rows found'

  return new Container([
    new Text(summary, { type: 'p', class: 'app-import-summary' }),
    new Container([
      new Container([headerRow, ...dataRows], { class: 'app-import-table', role: 'table' }),
    ], { class: 'app-import-table-wrap' }),
  ])
}

// ---------------------------------------------------------------------------
// Error report builder
// ---------------------------------------------------------------------------

/**
 * Download an XLSX error report for failed import rows.
 *
 * @param {Array<{ sheet: string, rowNum: number, name: string, status: string, message: string }>} failedRows
 * @returns {Promise<void>}
 */
async function downloadErrorReport(failedRows) {
  const today = new Date().toISOString().split('T')[0]
  await writeAndDownload(
    [
      {
        name: 'Import Errors',
        columns: [
          { header: 'Sheet', key: 'sheet', width: 14 },
          { header: 'Row', key: 'rowNum', width: 8 },
          { header: 'Name', key: 'name', width: 36 },
          { header: 'Status', key: 'status', width: 12 },
          { header: 'Error', key: 'message', width: 80 },
        ],
        data: failedRows,
      },
    ],
    `pivot-import-errors-${today}.xlsx`
  )
}

// ---------------------------------------------------------------------------
// Main factory
// ---------------------------------------------------------------------------

/**
 * Create the Import tab view for the Admin area.
 *
 * The tab owns its full lifecycle. Call `view.remove()` to clean up.
 *
 * @param {object} opts
 * @param {object} opts.siteApi - SiteApi instance
 * @param {object} opts.defs - Loaded definitions Map from loadDefinitions(siteApi)
 * @param {object[]} opts.scopeItems - Active scope items from loadScopes(siteApi)
 * @param {object[]} opts.existingProjects - All accessible SP projects (for template + validation)
 * @param {object[]} opts.existingPrograms - All accessible SP programs (for umbrella resolution)
 * @param {{ email: string, displayName: string }} opts.currentUserIdentity - Logged-in admin identity
 * @returns {View}
 */
export function createImportTab({ siteApi, defs, scopeItems, existingProjects, existingPrograms, currentUserIdentity }) {
  // Track any in-flight async operations so we can gate buttons
  let isValidating = false
  let isImporting = false
  let isDownloadingTemplate = false

  // Last validation result -- held so the Import button can reference it
  let lastValidation = null

  // Collected import results for error report
  let importFailedRows = []

  // Last set of pre-import error rows (file-level + row errors) for the error popup
  let lastErrorRows = []

  // -------------------------------------------------------------------------
  // Template download section
  // -------------------------------------------------------------------------

  const downloadTemplateBtn = new Button('Download template', {
    variant: 'secondary',
    class: 'app-import-btn',
  })

  const templateSection = new Container([
    new Text('Download Template', { type: 'h3', class: 'app-import-section-title' }),
    new Text('Downloads a pre-filled XLSX workbook with 5 sheets: Instructions, Projects, Updates, Existing Projects, and Lists (all allowed values).', { type: 'p', class: 'app-import-hint' }),
    downloadTemplateBtn,
  ], { class: 'app-import-section' })

  downloadTemplateBtn.setEventHandler('click', async () => {
    if (isDownloadingTemplate) return
    isDownloadingTemplate = true
    downloadTemplateBtn.isLoading = true
    const loading = Toast.loading('Building template...')
    try {
      await exportImportTemplate(siteApi, defs, scopeItems, existingProjects)
      loading.success('Template downloaded')
    } catch (err) {
      console.error('[ImportTab] exportImportTemplate failed', err)
      loading.error('Could not build template. Check console for details.')
    } finally {
      downloadTemplateBtn.isLoading = false
      isDownloadingTemplate = false
    }
  })

  // -------------------------------------------------------------------------
  // File picker + validation section
  // -------------------------------------------------------------------------

  const pickFileBtn = new Button('Choose file to import', {
    variant: 'primary',
    class: 'app-import-btn',
  })

  const fileHintText = new Text(
    `Accepts .xlsx files up to ${IMPORT_MAX_FILE_SIZE_MB} MB.`,
    { type: 'p', class: 'app-import-hint' }
  )

  // Swappable area: initially shows hint, then shows preview after validation
  const previewArea = new Container([], { class: 'app-import-preview-area' })

  // Action button row beneath preview -- held in a wrapper so it can be
  // shown/hidden via the .children setter (before first render .instance is null).
  const importBtn = new Button('Import valid rows', {
    variant: 'primary',
    class: 'app-import-btn',
    isDisabled: true,
  })

  const retryBtn = new Button('Choose different file', {
    variant: 'secondary',
    class: 'app-import-btn',
  })

  const actionRowWrapper = new Container([], { class: 'app-import-action-row-wrapper' })

  function showActionRow() {
    actionRowWrapper.children = [new Container([importBtn, retryBtn], { class: 'app-import-action-row' })]
  }

  function hideActionRow() {
    actionRowWrapper.children = []
  }

  const importSection = new Container([
    new Text('Import from Excel', { type: 'h3', class: 'app-import-section-title' }),
    fileHintText,
    pickFileBtn,
    previewArea,
    actionRowWrapper,
  ], { class: 'app-import-section' })

  // -------------------------------------------------------------------------
  // Result area (shown after import completes)
  // -------------------------------------------------------------------------

  const resultArea = new Container([], { class: 'app-import-result-area' })

  // -------------------------------------------------------------------------
  // Error popup Dialog (all-or-nothing rejection)
  // Lives in the View so the Router mounts it with the tab.
  // Content is rebuilt via Container .children setter on each open.
  // -------------------------------------------------------------------------

  const errDialogContentContainer = new Container([], { class: 'app-import-modal-body' })
  const errDialog = new Dialog({
    title: 'This file cannot be imported',
    class: 'app-modal-shell app-modal-shell--wide app-modal-shell--danger',
    closeOnFocusLoss: false,
    content: [errDialogContentContainer],
  })

  /**
   * Open the error popup with the given error rows.
   * Sets an onCloseHandler that shows the rejection notice in previewArea.
   *
   * @param {Array<{ sheet: string, rowNum: string|number, name: string, status: string, message: string }>} errorRows
   */
  function openErrorDialog(errorRows) {
    lastErrorRows = errorRows
    const errorCount = errorRows.length

    errDialog.onCloseHandler = () => {
      const showProblemsBtn = new Button('Show problems', {
        variant: 'secondary',
        class: 'app-cap-text-btn',
        onClickHandler: () => openErrorDialog(lastErrorRows),
      })
      previewArea.children = [
        new Container([
          new Text(
            `File rejected: ${errorCount} problem${errorCount !== 1 ? 's' : ''} found.`,
            { type: 'p', class: 'app-import-rejected-notice' }
          ),
          showProblemsBtn,
        ], { class: 'app-import-rejected-row' }),
      ]
    }

    const closeBtn = new Button('Close', {
      variant: 'secondary',
      onClickHandler: () => errDialog.close(),
    })

    const downloadReportBtn = new Button('Download error report', {
      variant: 'secondary',
      onClickHandler: async () => {
        downloadReportBtn.isLoading = true
        try {
          await downloadErrorReport(errorRows)
        } catch (err) {
          console.error('[ImportTab] downloadErrorReport (popup) failed', err)
          Toast.error('Could not build error report.')
        } finally {
          downloadReportBtn.isLoading = false
        }
      },
    })

    const errorTableRows = errorRows.map(row =>
      new Container([
        new Text(row.sheet, { type: 'span', class: 'app-import-td' }),
        new Text(String(row.rowNum), { type: 'span', class: 'app-import-td app-import-td--narrow' }),
        new Text(row.name || '', { type: 'span', class: 'app-import-td app-import-td--wide' }),
        new Text(row.message || '', { type: 'span', class: 'app-import-td app-import-td--issue app-import-td--reason' }),
      ], { class: 'app-import-tr app-import-tr--4col app-import-row--error' })
    )

    const headerRow = new Container([
      new Text('Sheet', { type: 'span', class: 'app-import-th' }),
      new Text('Row', { type: 'span', class: 'app-import-th app-import-th--narrow' }),
      new Text('Name', { type: 'span', class: 'app-import-th app-import-th--wide' }),
      new Text('Reason', { type: 'span', class: 'app-import-th' }),
    ], { class: 'app-import-tr app-import-tr--4col app-import-tr--head' })

    errDialogContentContainer.children = [
      new Text(
        'Nothing was imported. Fix these rows in the Excel file and upload it again.',
        { type: 'p', class: 'app-import-modal-desc' }
      ),
      new Container([
        new Container([headerRow, ...errorTableRows], { class: 'app-import-table', role: 'table' }),
      ], { class: 'app-import-table-wrap app-import-modal-table' }),
      new Container([downloadReportBtn, closeBtn], { class: 'app-modal-actions' }),
    ]
    errDialog.open()
  }

  // -------------------------------------------------------------------------
  // File pick + validate handler
  // -------------------------------------------------------------------------

  async function handleFilePick() {
    if (isValidating || isImporting) return
    lastValidation = null

    let fileResult
    try {
      fileResult = await loadFromFile({ accept: '.xlsx' })
    } catch (err) {
      // User cancelled or browser closed the dialog -- not an error
      console.warn('[ImportTab] loadFromFile cancelled or failed', err)
      return
    }

    if (!fileResult?.file) return

    // File size check before parsing
    if (fileResult.file.size > IMPORT_MAX_FILE_SIZE_BYTES) {
      Toast.error(`This file is larger than ${IMPORT_MAX_FILE_SIZE_MB} MB.`)
      return
    }

    // Reset previous state
    previewArea.children = []
    hideActionRow()

    isValidating = true
    pickFileBtn.isLoading = true

    const loading = Toast.loading('Validating file...')
    try {
      let projectRows = []
      let updateRows = []

      try {
        const buffer = await fileResult.file.arrayBuffer()

        const projectResult = await parseXLSX(buffer, { sheet: 'Projects' })
        projectRows = projectResult?.data || []

        const updatesResult = await parseXLSX(buffer, { sheet: 'Updates' })
        updateRows = updatesResult?.data || []
      } catch (err) {
        console.error('[ImportTab] Failed to parse XLSX sheets', err)
        loading.error('Could not read the file. Ensure it is a valid Pivot import template (.xlsx).')
        previewArea.children = [
          new Text('Could not read the file. Ensure it uses the Pivot import template format.', { type: 'p', class: 'app-import-error-banner' }),
        ]
        return
      }

      // Row count guards: reported as file-level errors in the popup, not as Toast
      const preFileErrors = []
      if (projectRows.length > IMPORT_MAX_PROJECTS) {
        preFileErrors.push({ sheet: 'Projects', rowNum: '-', name: '', status: 'Error', message: `The Projects sheet has more than ${IMPORT_MAX_PROJECTS} rows. Split it into smaller files.` })
      }
      if (updateRows.length > IMPORT_MAX_UPDATES) {
        preFileErrors.push({ sheet: 'Updates', rowNum: '-', name: '', status: 'Error', message: `The Updates sheet has more than ${IMPORT_MAX_UPDATES} rows. Split it into smaller files.` })
      }

      if (preFileErrors.length > 0) {
        loading.error(`File rejected: ${preFileErrors.length} problem${preFileErrors.length !== 1 ? 's' : ''} found`)
        openErrorDialog(preFileErrors)
        return
      }

      // Load fresh platform members for email resolution
      let platformMemberOptions = []
      try {
        platformMemberOptions = await getPlatformMemberOptions(siteApi)
      } catch (err) {
        console.warn('[ImportTab] getPlatformMemberOptions failed, email resolution limited to AD search', err)
      }

      let validation
      try {
        validation = await validateImportFile({
          projectRows,
          updateRows,
          defs,
          scopeItems,
          p4pScopeTitle: P4P_SCOPE_TITLE,
          existingProjects: existingProjects || [],
          existingPrograms: existingPrograms || [],
          platformMemberOptions,
          adminIdentity: currentUserIdentity,
        })
      } catch (err) {
        console.error('[ImportTab] validateImportFile threw unexpectedly', err)
        loading.error('Validation failed due to an unexpected error. Check console for details.')
        return
      }

      lastValidation = validation

      const { previewRows, validProjectRows, validUpdateProjectRows, validUpdateRows, createCount, updateCount, unchangedCount, fileErrors } = validation
      const totalReady = validProjectRows.length + validUpdateProjectRows.length + validUpdateRows.length

      // All-or-nothing: any file-level or row-level error rejects the whole file
      const allErrorRows = [
        ...(fileErrors || []),
        ...previewRows.filter(r => r.status === 'Error'),
      ]

      if (allErrorRows.length > 0) {
        loading.error(`File rejected: ${allErrorRows.length} problem${allErrorRows.length !== 1 ? 's' : ''} found`)
        openErrorDialog(allErrorRows)
        return
      }

      if (previewRows.length === 0) {
        loading.dismiss()
        previewArea.children = [
          new Text('No data rows found. Fill the Projects or Updates sheet with at least one row.', { type: 'p', class: 'app-import-hint' }),
        ]
        hideActionRow()
        return
      }

      // Fully valid file: show preview table and import button
      const tableView = buildPreviewTable(previewRows, { createCount, updateCount, unchangedCount })
      previewArea.children = [tableView]
      showActionRow()

      if (totalReady === 0) {
        importBtn.isDisabled = true
        importBtn.children = ['Nothing to import']
        loading.success('Validation complete: no changes needed')
      } else {
        importBtn.isDisabled = false
        importBtn.children = [`Import ${totalReady} row${totalReady !== 1 ? 's' : ''}`]
        loading.success(`Validation complete: ${totalReady} rows ready`)
      }
    } catch (err) {
      console.error('[ImportTab] handleFilePick unexpected error', err)
      Toast.error('An unexpected error occurred. Check console for details.')
    } finally {
      pickFileBtn.isLoading = false
      isValidating = false
    }
  }

  pickFileBtn.setEventHandler('click', handleFilePick)

  retryBtn.setEventHandler('click', () => {
    if (isImporting) return
    lastValidation = null
    lastErrorRows = []
    previewArea.children = []
    hideActionRow()
    importBtn.isDisabled = true
    importBtn.children = ['Import valid rows']
    resultArea.children = []
  })

  // -------------------------------------------------------------------------
  // Import execution handler
  // -------------------------------------------------------------------------

  importBtn.setEventHandler('click', async () => {
    if (isImporting || !lastValidation) return
    const { validProjectRows, validUpdateProjectRows, validUpdateRows, previewRows } = lastValidation

    isImporting = true
    importBtn.isLoading = true
    importBtn.isDisabled = true
    pickFileBtn.isDisabled = true
    importFailedRows = []

    // Rows that fail during write (separate from validation errors)
    const writeErrors = []

    // Map: placeholderKey -> actual UUID (populated as projects are created)
    const placeholderToUuid = new Map()

    const totalItems = validProjectRows.length + validUpdateProjectRows.length + validUpdateRows.length
    let doneCount = 0

    const progressText = new Text(`Writing 0 / ${totalItems}...`, { type: 'p', class: 'app-import-progress' })
    resultArea.children = [progressText]

    const updateProgress = () => {
      doneCount++
      progressText.children = [`Writing ${doneCount} / ${totalItems}...`]
    }

    const loading = Toast.loading(`Importing ${totalItems} item${totalItems !== 1 ? 's' : ''}...`)

    try {
      // Phase 1: Create new projects
      const projectTaskFns = validProjectRows.map(({ rowNum, fields, placeholderKey }) => async () => {
        const submittedBy = currentUserIdentity
        const { uuid, payload } = buildProjectPayload({ ...fields, submittedBy })
        try {
          await siteApi.list(LIST_PROJECTS).createItem(payload)
          placeholderToUuid.set(placeholderKey, uuid)
          updateProgress()
        } catch (err) {
          console.error('[ImportTab] createItem (project) failed', { rowNum, name: fields.projectName, err })
          writeErrors.push({ sheet: 'Projects', rowNum, name: fields.projectName, status: 'Failed', message: err?.message || String(err) })
          updateProgress()
          throw err
        }
      })

      await runConcurrent(projectTaskFns, CONCURRENCY_LIMIT)

      // Phase 2: Update existing projects (re-fetch each for a fresh etag before writing)
      const updateProjectTaskFns = validUpdateProjectRows.map(({ rowNum, fields, projectName, existingProject }) => async () => {
        let freshItem
        try {
          const items = await siteApi.list(LIST_PROJECTS).getItemByUUID(existingProject.UUID)
          freshItem = items?.[0]
          if (!freshItem) throw new Error('Project not found during re-fetch')
        } catch (err) {
          console.error('[ImportTab.updateProject] getItemByUUID failed', { uuid: existingProject.UUID, rowNum, err })
          writeErrors.push({ sheet: 'Projects', rowNum, name: projectName, status: 'Failed', message: 'Could not fetch project for update' })
          updateProgress()
          return
        }

        const payload = buildProjectUpdatePayload(fields)
        try {
          await siteApi.list(LIST_PROJECTS).updateItem(freshItem.Id, payload, freshItem['odata.etag'])
          updateProgress()
        } catch (err) {
          if (err?.name === 'ConcurrencyConflict') {
            console.error('[ImportTab.updateProject] ConcurrencyConflict', { rowNum, name: projectName, err })
            writeErrors.push({ sheet: 'Projects', rowNum, name: projectName, status: 'Failed', message: 'Concurrent edit detected. Re-upload to retry.' })
          } else {
            console.error('[ImportTab.updateProject] updateItem failed', { rowNum, name: projectName, err })
            writeErrors.push({ sheet: 'Projects', rowNum, name: projectName, status: 'Failed', message: err?.message || String(err) })
          }
          updateProgress()
          throw err
        }
      })

      await runConcurrent(updateProjectTaskFns, CONCURRENCY_LIMIT)

      // Phase 3: Resolve placeholder UUIDs in project-log update rows and write them
      const updateTaskFns = validUpdateRows.map(({ rowNum, fields }) => async () => {
        // Replace placeholder UUID with actual UUID if the project was just created
        let projectUuid = fields.projectUuid
        if (projectUuid && projectUuid.startsWith('_pending_project_')) {
          const actual = placeholderToUuid.get(projectUuid)
          if (!actual) {
            // The project creation failed -- skip this log entry
            writeErrors.push({ sheet: 'Updates', rowNum, name: fields.projectUuid, status: 'Skipped', message: 'Target project could not be created' })
            updateProgress()
            return
          }
          projectUuid = actual
        }

        const payload = buildUpdatePayload({ ...fields, projectUuid })
        try {
          await siteApi.list(LIST_PROJECT_UPDATES).createItem(payload)
          updateProgress()
        } catch (err) {
          console.error('[ImportTab] createItem (update) failed', { rowNum, err })
          writeErrors.push({ sheet: 'Updates', rowNum, name: fields.title || fields.description?.slice(0, 30), status: 'Failed', message: err?.message || String(err) })
          updateProgress()
          throw err
        }
      })

      await runConcurrent(updateTaskFns, CONCURRENCY_LIMIT)

      // Build result summary
      const writeProjectErrors = writeErrors.filter(e => e.sheet === 'Projects')
      const projectsCreated = validProjectRows.length - writeProjectErrors.filter(e => validProjectRows.some(r => r.rowNum === e.rowNum)).length
      const projectsUpdated = validUpdateProjectRows.length - writeProjectErrors.filter(e => validUpdateProjectRows.some(r => r.rowNum === e.rowNum)).length
      const updatesCreated = validUpdateRows.length - writeErrors.filter(e => e.sheet === 'Updates').length
      const failedCount = writeErrors.length

      importFailedRows = [
        ...previewRows.filter(r => r.status === 'Error'),
        ...writeErrors,
      ]

      const summaryParts = []
      if (projectsCreated > 0) summaryParts.push(`${projectsCreated} project${projectsCreated !== 1 ? 's' : ''} created`)
      if (projectsUpdated > 0) summaryParts.push(`${projectsUpdated} project${projectsUpdated !== 1 ? 's' : ''} updated`)
      if (updatesCreated > 0) summaryParts.push(`${updatesCreated} log entr${updatesCreated !== 1 ? 'ies' : 'y'} added`)
      if (failedCount > 0) summaryParts.push(`${failedCount} row${failedCount !== 1 ? 's' : ''} failed`)

      const summaryMsg = summaryParts.join(', ') || 'Nothing imported'

      if (failedCount > 0) {
        loading.error(`Import complete with errors: ${summaryMsg}`)
      } else {
        loading.success(`Import complete: ${summaryMsg}`)
      }

      const resultChildren = [
        new Text('Import complete', { type: 'h3', class: 'app-import-section-title' }),
        new Text(summaryMsg, { type: 'p', class: 'app-import-summary' }),
      ]

      if (importFailedRows.length > 0) {
        const errorReportBtn = new Button('Download error report', { variant: 'secondary', class: 'app-import-btn' })
        errorReportBtn.setEventHandler('click', async () => {
          errorReportBtn.isLoading = true
          try {
            await downloadErrorReport(importFailedRows)
          } catch (err) {
            console.error('[ImportTab] downloadErrorReport failed', err)
            Toast.error('Could not build error report.')
          } finally {
            errorReportBtn.isLoading = false
          }
        })
        resultChildren.push(errorReportBtn)
      }

      const newImportBtn = new Button('Import another file', { variant: 'secondary', class: 'app-import-btn' })
      newImportBtn.setEventHandler('click', () => {
        lastValidation = null
        lastErrorRows = []
        previewArea.children = []
        hideActionRow()
        importBtn.isDisabled = true
        importBtn.children = ['Import valid rows']
        resultArea.children = []
        isImporting = false
        pickFileBtn.isDisabled = false
      })
      resultChildren.push(newImportBtn)

      resultArea.children = [new Container(resultChildren, { class: 'app-import-section' })]
      // Hide the action row since the result section replaces it
      hideActionRow()
    } catch (err) {
      // Unexpected error from runConcurrent itself (not individual task failures, those are caught inside)
      console.error('[ImportTab] Import execution failed', err)
      Toast.error('Import stopped unexpectedly. Check console for details.')
    } finally {
      importBtn.isLoading = false
      importBtn.isDisabled = false
      pickFileBtn.isDisabled = false
      isImporting = false
    }
  })

  // -------------------------------------------------------------------------
  // Assemble view
  // -------------------------------------------------------------------------

  // errDialog lives in the View so the Router mounts it with the tab
  // (a standalone render() before the route exists leaves it detached -- same fix as Scopes tab).
  const view = new View([
    new Container([
      new Text('Import from Excel', { type: 'h2', class: 'app-admin-page-title' }),
      new Text('Create new projects or update existing ones, and add project log entries, by uploading a filled Pivot import template. Leave the Pivot ID column empty to create; fill it to update non-sensitive fields on an existing project.', { type: 'p', class: 'app-import-hint app-import-intro' }),
    ], { class: 'app-admin-page-header' }),
    templateSection,
    importSection,
    resultArea,
    errDialog,
  ])

  return view
}
