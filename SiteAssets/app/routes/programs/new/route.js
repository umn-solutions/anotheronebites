import { defineRoute, Container, Text, TextInput, TextArea, ComboBox, Button, FormField, SiteApi, Router, Toast, PeoplePicker, Loader, CurrentUser } from '../../../libs/nofbiz/nofbiz.base.js'
import { LIST_PROGRAMS, QUERY_PARAM_DRAFT } from '../../../utils/constants.js'
import { createLabeledField, createMultiPersonPicker, optionToUserIdentity, resetPeoplePickerToStored, comboValue, focusFirstRequired } from '../../../utils/form-helpers.js'
import { getFieldHint } from '../../../utils/field-descriptions.js'
import { generateStructuredId } from '../../../utils/id-generator.js'
import { loadScopes, getUserScopeOptions } from '../../../utils/scopes.js'
import { createUmbrellaPicker, seedUmbrellaCurrent } from '../../../utils/umbrella-picker.js'
import { fetchAllDelegations, deriveUserScopes } from '../../../utils/access-control.js'
import { serializeProgramDraft, saveDraft, loadDraftById, attemptDraftDeletion as _attemptDraftDeletion } from '../../../utils/drafts.js'
import { consumeQueryParam } from '../../../utils/query-params.js'

export default defineRoute(async (config) => {
  config.setRouteTitle('Create Program')

  const siteApi = new SiteApi()
  const user = new CurrentUser()

  // Read and immediately strip the draftId query param so it cannot leak into
  // later navigations (SPARC Router fragment-only URLs inherit existing ?search).
  const rawDraftId = consumeQueryParam(QUERY_PARAM_DRAFT)
  const incomingDraftId = rawDraftId ? parseInt(rawDraftId, 10) : null

  const [scopeItems, delegations] = await Promise.all([
    loadScopes(siteApi),
    fetchAllDelegations(siteApi),
  ])
  const umbrellaCtx = {
    siteApi,
    userEmail: user.get('email'),
    siteAccessLevel: user.accessLevel,
    delegations,
    userScopes: deriveUserScopes(scopeItems, user.get('email')),
    excludeUuid: undefined,
  }
  const pmScopeOptions = getUserScopeOptions(scopeItems, user.get('email'), user.accessLevel)

  // Draft state: persists across saves within this route session
  let activeDraftId   = incomingDraftId
  let activeDraftEtag = null

  // Pre-populate from stored draft when resuming
  let prefill = null
  if (incomingDraftId) {
    const draftResult = await loadDraftById(siteApi, user.get('email'), incomingDraftId, '[programs/new]')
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
  const programNameField = new FormField({
    value: pf.programName ?? '',
    validatorCallback: (v) => v.length > 0,
  })
  const contextField = new FormField({
    value: pf.context ?? '',
    validatorCallback: (v) => v.length > 0,
  })
  const umbrellaField    = new FormField({ value: pf.umbrella     ?? '' })
  const sponsorField     = new FormField({ value: pf.sponsor      ?? '' })
  const pmScopeField     = new FormField({ value: pf.pmScope      ?? '' })
  const stakeholdersField= new FormField({ value: Array.isArray(pf.stakeholders) ? pf.stakeholders : [] })

  const loader = new Loader(new Text('Saving...'), { class: 'app-fullpage-loader' })

  // ---------------------------------------------------------------------------
  // Draft deletion helper (used after successful create)
  // ---------------------------------------------------------------------------

  function attemptDraftDeletion(draftId) {
    return _attemptDraftDeletion(siteApi, user.get('email'), draftId, '[programs/new]', 'program')
  }

  // ---------------------------------------------------------------------------
  // Submit
  // ---------------------------------------------------------------------------

  async function handleSubmit() {
    const requiredFields = [
      { field: programNameField, label: 'Program name' },
      { field: contextField, label: 'Context' },
      { field: sponsorField, label: 'Program sponsor', test: v => !!(v?.value?.email || v?.email) },
    ]
    if (pmScopeOptions.length > 0) {
      requiredFields.push({ field: pmScopeField, label: 'PM scope', test: v => !!comboValue(v) })
    }
    if (focusFirstRequired(requiredFields)) return

    const uuid = generateStructuredId('PROG')
    submitBtn.isLoading = true
    loader.toggleLoader()
    try {
      await siteApi.list(LIST_PROGRAMS).createItem({
        Title: programNameField.value,
        UUID: uuid,
        Context: contextField.value,
        ProgramSponsor: optionToUserIdentity(sponsorField.value) || '',
        Stakeholders: stakeholdersField.value,
        UmbrellaProgram: (umbrellaField.value?.label || '').replace(/^\[(?:Program|Project)\]\s*/, ''),
        LinkedPrograms: umbrellaField.value?.value || '',
        PMScope: comboValue(pmScopeField.value),
        SubmittedBy: { email: user.get('email'), displayName: user.get('displayName') },
        SubmittedByEmail: user.get('email'),
      })
      if (activeDraftId) await attemptDraftDeletion(activeDraftId)
      Toast.success('Program created')
      Router.navigateTo('/')
    } catch (err) {
      console.error('Create program failed:', err)
      Toast.error('Failed to create program')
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
      const payload = serializeProgramDraft({
        programName:  programNameField.value,
        context:      contextField.value,
        sponsor:      sponsorField.value,
        stakeholders: stakeholdersField.value,
        pmScope:      pmScopeField.value,
        umbrella:     umbrellaField.value,
      })
      const { id, etag } = await saveDraft(siteApi, user, {
        draftId:   activeDraftId,
        draftEtag: activeDraftEtag,
        itemType:  'Program',
        payload,
      })
      activeDraftId   = id
      activeDraftEtag = etag
      loading.success('Draft saved')
    } catch (err) {
      console.error('[programs/new] save draft failed', err)
      if (err?.name === 'ConcurrencyConflict') {
        loading.error('Draft was modified elsewhere. Please reload and try again.')
      } else {
        loading.error('Could not save draft')
      }
    } finally {
      if (saveBtn.isAlive) saveBtn.isLoading = false
    }
  }

  const submitBtn = new Button('Create program', {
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

  // Section heading row (title left, "* required" meta right)
  const sectionHeadingRow = new Container([
    new Text('Program details', { type: 'h2', class: 'app-create-section__heading' }),
    new Text('* required', { type: 'span', class: 'app-create-section__meta' }),
  ], { class: 'app-create-section__heading-row' })

  // Long fields: program name (full width), context (full width)
  const nameField           = createLabeledField('Program name', new TextInput(programNameField, { placeholder: 'e.g. Digital Transformation' }), true, getFieldHint('program', 'programName'))
  const contextFieldLabeled = createLabeledField('Context', new TextArea(contextField, { placeholder: 'What is this program for, and what sits under it?' }), true, getFieldHint('program', 'context'))

  // Build sponsor picker and seed from draft value if present
  const sponsorPicker = new PeoplePicker(sponsorField, { placeholder: 'Select sponsor' })
  if (pf.sponsor?.value?.email) {
    resetPeoplePickerToStored(sponsorPicker, sponsorField, pf.sponsor.value)
  }

  // Short selects: 2-up grid (parent program, sponsor, PM scope, stakeholders)
  const umbrellaPicker = createUmbrellaPicker(umbrellaField, umbrellaCtx)
  // Seed from draft value so the stored selection is visible without a search
  if (pf.umbrella?.value && pf.umbrella?.label) {
    seedUmbrellaCurrent(umbrellaPicker, umbrellaField, pf.umbrella)
  }

  const shortSelects = new Container([
    createLabeledField('Umbrella Project', umbrellaPicker, false, getFieldHint('program', 'umbrellaProject')),
    createLabeledField('Program sponsor', sponsorPicker, true, getFieldHint('program', 'sponsor')),
    createLabeledField('PM scope', new ComboBox(pmScopeField, pmScopeOptions, { allowFiltering: false, placeholder: 'Select PM scope', isDisabled: pmScopeOptions.length === 0 }), pmScopeOptions.length > 0, pmScopeOptions.length === 0 ? getFieldHint('program', 'pmScopeNoScope') : getFieldHint('program', 'pmScope')),
    createMultiPersonPicker('Stakeholders', stakeholdersField, false, { description: getFieldHint('program', 'stakeholders') }),
  ], { class: 'app-create-fields-2up' })

  const sectionCard = new Container([
    sectionHeadingRow,
    nameField,
    contextFieldLabeled,
    shortSelects,
  ], { class: 'app-create-section' })

  // Footer: Cancel left, Save as draft | Create program right
  const footer = new Container([
    cancelBtn,
    new Container([], { class: 'app-create-footer__spacer' }),
    saveBtn,
    submitBtn,
  ], { class: 'app-create-footer' })

  // Intro block
  const introBlock = new Container([
    new Text('Create', { type: 'span', class: 'app-create-intro__overline' }),
    new Text('New program', { type: 'h1', class: 'app-create-intro__title' }),
    new Text('A program groups projects and other programs. Projects inherit its dates unless they set their own.', { type: 'p', class: 'app-create-intro__purpose' }),
  ], { class: 'app-create-intro' })

  const column = new Container([
    introBlock,
    sectionCard,
    footer,
  ], { class: 'app-create-column' })

  const page = new Container([column], { class: 'app-create-page' })

  return [loader, page]
})
