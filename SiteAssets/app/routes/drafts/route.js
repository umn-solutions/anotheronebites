import {
  defineRoute,
  Container,
  Text,
  Button,
  Toast,
  Dialog,
  SiteApi,
  CurrentUser,
  Router,
  Loader,
} from '../../libs/nofbiz/nofbiz.base.js'
import { QUERY_PARAM_DRAFT } from '../../utils/constants.js'
import { loadUserDrafts, deleteDraft } from '../../utils/drafts.js'

export default defineRoute(async (config) => {
  config.setRouteTitle('My Drafts')

  const siteApi = new SiteApi()
  const user = new CurrentUser()
  const userEmail = user.get('email')

  // ---------------------------------------------------------------------------
  // Shared delete dialog (one instance, retargeted per row via setTarget)
  // ---------------------------------------------------------------------------

  const deleteConfirmBtn = new Button('Delete', {
    class: 'app-btn-danger-solid',
  })
  const deleteCancelBtn = new Button('Cancel', {
    class: 'app-btn-secondary',
  })

  let _deleteTarget = null  // { id, etag, titleText }

  // Named reference so we can update the message text via the .children setter
  // when the user opens the dialog for a specific draft (no direct DOM mutation).
  const deleteDialogMsg = new Container([], { class: 'app-draft-delete-msg' })

  const deleteDialog = new Dialog({
    title: 'Delete draft',
    class: 'app-modal-shell app-modal-shell--danger',
    content: [
      deleteDialogMsg,
      new Container([deleteCancelBtn, deleteConfirmBtn], { class: 'app-modal-actions' }),
    ],
  })

  deleteCancelBtn.onClickHandler = () => deleteDialog.close()

  deleteConfirmBtn.onClickHandler = async () => {
    if (!_deleteTarget) return
    deleteConfirmBtn.isLoading = true
    const loading = Toast.loading('Deleting draft...')
    try {
      await deleteDraft(siteApi, _deleteTarget.id, _deleteTarget.etag)
      loading.success('Draft deleted')
      deleteDialog.close()
      await refreshList()
    } catch (err) {
      console.error('[drafts] delete failed', { id: _deleteTarget.id, err })
      if (err?.name === 'ConcurrencyConflict') {
        loading.error('The draft was modified elsewhere. Please refresh and try again.')
      } else {
        loading.error('Could not delete draft')
      }
    } finally {
      if (deleteConfirmBtn.isAlive) deleteConfirmBtn.isLoading = false
    }
  }

  // ---------------------------------------------------------------------------
  // List container (rebuilt on load and after delete)
  // ---------------------------------------------------------------------------

  const listContainer = new Container([], { class: 'app-drafts-list' })

  const loader = new Loader(new Text('Loading...'), { class: 'app-fullpage-loader' })

  /**
   * Build a single draft card row.
   * @param {object} item - Drafts list item (auto-parsed by ListApi)
   */
  function buildDraftRow(item) {
    const itemType = item.ItemType || '?'
    const title = item.Title || 'Untitled draft'
    const savedAt = item.Modified
      ? new Date(item.Modified).toLocaleDateString('en-GB', {
          year: 'numeric', month: 'short', day: 'numeric',
          hour: '2-digit', minute: '2-digit',
        })
      : ''

    // Resume destination and query param
    const routeMap = {
      Project:  'projects/new',
      Proposal: 'proposals/new',
      Program:  'programs/new',
    }
    const destination = routeMap[itemType]

    const resumeBtn = new Button('Resume', {
      class: 'app-btn-primary app-btn-primary--row',
      onClickHandler: () => {
        if (!destination) {
          Toast.error(`Unknown draft type: ${itemType}`)
          return
        }
        Router.navigateTo(destination, { query: { [QUERY_PARAM_DRAFT]: String(item.Id) } })
      },
    })

    const rowDeleteBtn = new Button('Delete', {
      class: 'app-btn-danger-outline app-btn-secondary--row',
      onClickHandler: () => {
        _deleteTarget = { id: item.Id, etag: item['odata.etag'], titleText: title }
        // Update dialog body text via the .children setter -- never via direct DOM mutation.
        deleteDialogMsg.children = [`Delete "${title}"? This cannot be undone.`]
        deleteDialog.open()
      },
    })

    return new Container([
      new Container([
        new Text(title, { type: 'span', class: 'app-draft-row__title' }),
        new Container([
          new Text(itemType, { type: 'span', class: `app-draft-row__type app-draft-type--${itemType.toLowerCase()}` }),
        ], { class: 'app-draft-row__type-wrap' }),
      ], { class: 'app-draft-row__left' }),
      new Container([
        new Text(savedAt, { type: 'span', class: 'app-draft-row__date' }),
        resumeBtn,
        rowDeleteBtn,
      ], { class: 'app-draft-row__actions' }),
    ], { class: 'app-draft-row' })
  }

  /**
   * Render empty state per design-system.md spec.
   */
  function buildEmptyState() {
    return new Container([
      new Text('No drafts', { type: 'h2', class: 'app-empty-state__heading' }),
      new Text('Forms you save as drafts appear here. Resume them at any time.', {
        type: 'p', class: 'app-empty-state__description',
      }),
      new Button('Go to home', {
        class: 'app-btn-secondary',
        onClickHandler: () => Router.navigateTo('/'),
      }),
    ], { class: 'app-empty-state' })
  }

  /**
   * Fetch drafts and rebuild the list container.
   * @param {boolean} [showLoader=true] - Whether to toggle the Loader overlay.
   *   Pass false for the initial call which runs before the route is rendered
   *   (Loader is not yet alive at that point; toggling it logs a no-op warning).
   */
  async function refreshList(showLoader = true) {
    if (showLoader && loader.isAlive) loader.toggleLoader()
    try {
      const drafts = await loadUserDrafts(siteApi, userEmail)
      if (drafts.length === 0) {
        listContainer.children = [buildEmptyState()]
      } else {
        listContainer.children = drafts.map(buildDraftRow)
      }
    } catch (err) {
      console.error('[drafts] failed to load drafts', { userEmail, err })
      Toast.error('Could not load drafts')
      listContainer.children = [buildEmptyState()]
    } finally {
      if (showLoader && loader.isAlive) loader.toggleLoader()
    }
  }

  // Initial load -- Loader is not yet rendered (route hasn't returned yet),
  // so skip the toggle to avoid the "[Loader.enable] not alive" warning.
  await refreshList(false)

  // ---------------------------------------------------------------------------
  // Page layout
  // ---------------------------------------------------------------------------

  const pageHeader = new Container([
    new Text('My Drafts', { type: 'h1', class: 'app-page-title' }),
    new Text('Saved form states you can resume and submit later.', {
      type: 'p', class: 'app-page-subtitle',
    }),
  ], { class: 'app-drafts-header' })

  const page = new Container([
    pageHeader,
    listContainer,
  ], { class: 'app-drafts-page' })

  deleteDialog.render()

  return [loader, page, deleteDialog]
})
