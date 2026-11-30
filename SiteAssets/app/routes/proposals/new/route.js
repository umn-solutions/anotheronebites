import { defineRoute, Container, Text, TextInput, TextArea, ComboBox, Button, FormField, SiteApi, Router, Toast, Loader, CurrentUser } from '../../../libs/nofbiz/nofbiz.base.js'
import { LIST_PROPOSALS, PROJECT_STATUS_PIPELINE, QUERY_PARAM_DRAFT } from '../../../utils/constants.js'
import { createLabeledField, comboValue, focusFirstRequired } from '../../../utils/form-helpers.js'
import { getFieldHint } from '../../../utils/field-descriptions.js'
import { generateStructuredId } from '../../../utils/id-generator.js'
import { loadDefinitions } from '../../../utils/definitions.js'
import { loadScopes, getUserScopeOptions, getDefaultUserScope } from '../../../utils/scopes.js'
import { serializeProposalDraft, saveDraft, loadDraftById, attemptDraftDeletion as _attemptDraftDeletion } from '../../../utils/drafts.js'
import { consumeQueryParam } from '../../../utils/query-params.js'

export default defineRoute(async (config) => {
  config.setRouteTitle('Create Proposal')

  const siteApi = new SiteApi()
  const user = new CurrentUser()
  const currentUserEmail = user.get('email')

  // Read and immediately strip the draftId query param so it cannot leak into
  // later navigations (SPARC Router uses fragment-only URLs that inherit the
  // existing ?search string on every pushState call).
  const rawDraftId = consumeQueryParam(QUERY_PARAM_DRAFT)
  const incomingDraftId = rawDraftId ? parseInt(rawDraftId, 10) : null

  const [defs, scopeItems] = await Promise.all([
    loadDefinitions(siteApi),
    loadScopes(siteApi),
  ])
  const projectTypes = defs.get('ProjectTypes')
  const businessLines = defs.get('BusinessLines')
  const projectStatuses = defs.get('ProjectStatuses')
  const pmScopeOptions = getUserScopeOptions(scopeItems, currentUserEmail, user.accessLevel)

  // Draft state: persists across saves within this route session
  let activeDraftId = incomingDraftId
  let activeDraftEtag = null

  // Pre-populate from stored draft when resuming
  let prefill = null
  if (incomingDraftId) {
    const draftResult = await loadDraftById(siteApi, currentUserEmail, incomingDraftId, '[proposals/new]')
    if (draftResult) {
      activeDraftEtag = draftResult.etag
      prefill = draftResult.payload
    } else {
      Toast.warning('Draft could not be loaded. Opening a blank form.')
      activeDraftId = null
    }
  }

  const pf = prefill?.fields ?? {}

  // Form fields -- pre-populated from draft when available
  const titleField       = new FormField({ value: pf.title        ?? '', validatorCallback: (v) => v.length > 0 })
  const contextField     = new FormField({ value: pf.context      ?? '', validatorCallback: (v) => v.length > 0 })
  const projectTypeField = new FormField({ value: pf.projectType  ?? '' })
  const businessLineField= new FormField({ value: pf.businessLine ?? '' })
  const pmScopeField     = new FormField({ value: pf.pmScope      ?? (getDefaultUserScope(scopeItems, currentUserEmail) || '') })
  const statusField      = new FormField({ value: pf.status       ?? { label: PROJECT_STATUS_PIPELINE, value: PROJECT_STATUS_PIPELINE } })

  // Ensure prefilled project type is in dataset (may have been created via allowCreate)
  const prefillType = comboValue(pf.projectType)
  if (prefillType && !projectTypes.includes(prefillType)) projectTypes.push(prefillType)
  const prefillBl = comboValue(pf.businessLine)
  if (prefillBl && !businessLines.includes(prefillBl)) businessLines.push(prefillBl)

  const loader = new Loader(new Text('Saving...'), { class: 'app-fullpage-loader' })

  // ---------------------------------------------------------------------------
  // Draft deletion helper (used after successful create)
  // ---------------------------------------------------------------------------

  function attemptDraftDeletion(draftId) {
    return _attemptDraftDeletion(siteApi, currentUserEmail, draftId, '[proposals/new]', 'proposal')
  }

  // ---------------------------------------------------------------------------
  // Submit
  // ---------------------------------------------------------------------------

  async function handleSubmit() {
    const requiredFields = [
      { field: titleField, label: 'Title' },
      { field: contextField, label: 'Context' },
      { field: projectTypeField, label: 'Category', test: v => !!comboValue(v) },
    ]
    if (pmScopeOptions.length > 0) {
      requiredFields.push({ field: pmScopeField, label: 'PM scope', test: v => !!comboValue(v) })
    }
    if (focusFirstRequired(requiredFields)) return

    const uuid = generateStructuredId('PROP')
    submitBtn.isLoading = true
    loader.toggleLoader()
    try {
      await siteApi.list(LIST_PROPOSALS).createItem({
        Title: titleField.value,
        UUID: uuid,
        Context: contextField.value,
        ProjectType: comboValue(projectTypeField.value),
        BusinessLine: comboValue(businessLineField.value),
        Status: comboValue(statusField.value),
        PMScope: comboValue(pmScopeField.value),
        SubmittedBy: { email: user.get('email'), displayName: user.get('displayName') },
        SubmittedByEmail: user.get('email'),
      })
      // Delete draft (if any) after successful creation
      if (activeDraftId) await attemptDraftDeletion(activeDraftId, activeDraftEtag)
      Toast.success('Proposal created')
      Router.navigateTo('/')
    } catch (err) {
      console.error('Create proposal failed:', err)
      Toast.error('Failed to create proposal')
    } finally {
      loader.toggleLoader()
      if (submitBtn.isAlive) submitBtn.isLoading = false
    }
  }

  // ---------------------------------------------------------------------------
  // Save as draft
  // ---------------------------------------------------------------------------

  async function handleSaveAsDraft() {
    saveBtn.isLoading = true
    const loading = Toast.loading('Saving draft...')
    try {
      const payload = serializeProposalDraft({
        title:        titleField.value,
        context:      contextField.value,
        projectType:  projectTypeField.value,
        businessLine: businessLineField.value,
        pmScope:      pmScopeField.value,
        status:       statusField.value,
      })
      const { id, etag } = await saveDraft(siteApi, user, {
        draftId:   activeDraftId,
        draftEtag: activeDraftEtag,
        itemType:  'Proposal',
        payload,
      })
      activeDraftId   = id
      activeDraftEtag = etag
      loading.success('Draft saved')
    } catch (err) {
      console.error('[proposals/new] save draft failed', err)
      if (err?.name === 'ConcurrencyConflict') {
        loading.error('Draft was modified elsewhere. Please reload and try again.')
      } else {
        loading.error('Could not save draft')
      }
    } finally {
      if (saveBtn.isAlive) saveBtn.isLoading = false
    }
  }

  const submitBtn = new Button('Create proposal', {
    class: 'app-btn-primary',
    onClickHandler: handleSubmit,
  })

  const saveBtn = new Button('Save as draft', {
    class: 'app-btn-secondary',
    onClickHandler: handleSaveAsDraft,
  })

  const cancelBtn = new Button('Cancel', {
    class: 'app-btn-secondary',
    onClickHandler: () => Router.navigateTo('/'),
  })

  // Section heading row
  const sectionHeadingRow = new Container([
    new Text('Proposal details', { type: 'h2', class: 'app-create-section__heading' }),
    new Text('* required', { type: 'span', class: 'app-create-section__meta' }),
  ], { class: 'app-create-section__heading-row' })

  // Long fields: title (full width), context (full width)
  const titleLabeled   = createLabeledField('Title',   new TextInput(titleField, { placeholder: 'e.g. API Gateway Modernization' }), true, getFieldHint('proposal', 'title'))
  const contextLabeled = createLabeledField('Context', new TextArea(contextField, { placeholder: 'What is being proposed, and why now?' }), true, getFieldHint('proposal', 'context'))

  // 2x2 grid: Category, Business line, PM scope, Status
  const shortSelects = new Container([
    createLabeledField('Category',     new ComboBox(projectTypeField, projectTypes, { allowFiltering: false, allowCreate: true, placeholder: 'Select...' }), true, getFieldHint('proposal', 'category')),
    createLabeledField('Business line',new ComboBox(businessLineField, businessLines, { allowFiltering: true, allowCreate: true, placeholder: 'Select...' }), false, getFieldHint('proposal', 'businessLine')),
    createLabeledField('PM scope', new ComboBox(pmScopeField, pmScopeOptions, { allowFiltering: false, placeholder: 'Select PM scope', isDisabled: pmScopeOptions.length === 0 }), pmScopeOptions.length > 0, pmScopeOptions.length === 0 ? getFieldHint('proposal', 'pmScopeNoScope') : getFieldHint('proposal', 'pmScope')),
    createLabeledField('Status',       new ComboBox(statusField, projectStatuses, { allowFiltering: false, placeholder: 'Select status' }), false, getFieldHint('proposal', 'status')),
  ], { class: 'app-create-fields-2up' })

  const sectionCard = new Container([
    sectionHeadingRow,
    titleLabeled,
    contextLabeled,
    shortSelects,
  ], { class: 'app-create-section' })

  // Footer: Cancel left, Save as draft | Create proposal right
  const footer = new Container([
    cancelBtn,
    new Container([], { class: 'app-create-footer__spacer' }),
    saveBtn,
    submitBtn,
  ], { class: 'app-create-footer' })

  // Intro block
  const introBlock = new Container([
    new Text('Create', { type: 'span', class: 'app-create-intro__overline' }),
    new Text('New proposal', { type: 'h1', class: 'app-create-intro__title' }),
    new Text('A proposal is a candidate project awaiting review.', { type: 'p', class: 'app-create-intro__purpose' }),
  ], { class: 'app-create-intro' })

  const column = new Container([
    introBlock,
    sectionCard,
    footer,
  ], { class: 'app-create-column' })

  const page = new Container([column], { class: 'app-create-page' })

  return [loader, page]
})
