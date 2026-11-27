import { Button, Dialog, Container, Text, Toast, Router } from '../libs/nofbiz/nofbiz.base.js'

// Split a semicolon-separated UUID list into trimmed, non-empty ids.
export const splitUuids = (v) => (v || '').split(';').map(s => s.trim()).filter(Boolean)

/**
 * Build a reusable "delete with confirmation" action.
 * Returns { triggerButton, dialog, setTarget }.
 *
 * Caller places triggerButton in the UI and MUST include dialog in the route's
 * returned component array.
 *
 * setTarget({ message, warning?, onConfirm }) updates the dialog body and confirm
 * handler before each open — use when one dialog instance serves multiple items
 * (e.g. per-row delete in a list). In that mode call setTarget(...) then
 * dialog.open() directly instead of using triggerButton.
 *
 * @param {object} opts
 * @param {string}       opts.triggerLabel
 * @param {string}       opts.dialogTitle
 * @param {string}      [opts.message]       Initial body text (can be updated via setTarget)
 * @param {string}      [opts.warning]       Secondary paragraph (can be updated via setTarget)
 * @param {string}      [opts.confirmLabel]
 * @param {function}     opts.onConfirm      Async confirm function (can be updated via setTarget)
 * @param {string}      [opts.loadingText]
 * @param {string}      [opts.successText]
 * @param {string}      [opts.errorText]
 * @param {string}      [opts.conflictText]  Message for 412 ConcurrencyConflict (default: errorText)
 * @param {string|null} [opts.navigateTo]    Route after success; null skips navigation
 * @param {function}    [opts.onSuccess]     Async callback invoked after success (after navigation)
 * @returns {{ triggerButton: Button, dialog: Dialog, setTarget: function }}
 */
export function createDeleteAction({
  triggerLabel,
  dialogTitle,
  message,
  warning,
  confirmLabel = 'Delete',
  onConfirm,
  loadingText = 'Deleting...',
  successText = 'Deleted',
  errorText = 'Failed to delete',
  conflictText = null,
  navigateTo = '/',
  onSuccess = null,
}) {
  let currentOnConfirm = onConfirm || (() => {})

  const confirmBtn = new Button(confirmLabel, {
    variant: 'danger',
    class: 'app-btn-danger-solid'
  })

  let dialog = null

  const cancelBtn = new Button('Cancel', {
    variant: 'secondary',
    class: 'app-btn-secondary',
    onClickHandler: () => dialog.close()
  })

  // Mutable containers so setTarget can update content without rebuilding the dialog.
  const messageContainer = new Container(message ? [new Text(message, { type: 'p' })] : [])
  const warningContainer = new Container(warning ? [new Text(warning, { type: 'p', class: 'app-modal-shell__warning' })] : [])

  dialog = new Dialog({
    title: dialogTitle,
    class: 'app-modal-shell app-modal-shell--danger',
    content: [
      messageContainer,
      warningContainer,
      new Container([cancelBtn, confirmBtn], { class: 'app-modal-actions' })
    ],
    onCloseHandler: () => {},
  })

  confirmBtn.onClickHandler = async () => {
    confirmBtn.isLoading = true
    const loading = Toast.loading(loadingText)
    try {
      await currentOnConfirm()
      loading.success(successText)
      dialog.close()
      if (navigateTo !== null) Router.navigateTo(navigateTo)
      if (onSuccess) await onSuccess()
    } catch (err) {
      console.error('[DeleteAction] confirm failed', err)
      if (err?.name === 'ConcurrencyConflict' && conflictText) {
        loading.error(conflictText)
      } else {
        loading.error(errorText)
      }
    } finally {
      if (confirmBtn.isAlive) confirmBtn.isLoading = false
    }
  }

  const triggerButton = new Button(triggerLabel, {
    variant: 'secondary',
    class: 'app-btn-danger-outline',
    onClickHandler: () => dialog.open(),
  })

  /**
   * Update the dialog body and confirm handler before opening for a specific item.
   * Usage: action.setTarget({ message, warning?, onConfirm }); action.dialog.open()
   */
  function setTarget({ message: msg, warning: warn = null, onConfirm: fn }) {
    messageContainer.children = msg ? [new Text(msg, { type: 'p' })] : []
    warningContainer.children = warn ? [new Text(warn, { type: 'p', class: 'app-modal-shell__warning' })] : []
    currentOnConfirm = fn || (() => {})
  }

  return { triggerButton, dialog, setTarget }
}
