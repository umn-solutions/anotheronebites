import {
	defineRoute,
	ViewSwitcher,
	View,
	Container,
	Text,
	TextInput,
	TextArea,
	NumberInput,
	DateInput,
	ComboBox,
	Button,
	FormField,
	Router,
	Toast,
	PeoplePicker,
	Loader,
	CurrentUser,
	SystemError,
} from "../../../libs/nofbiz/nofbiz.base.js";

import {
	LIST_PROJECTS,
	LIST_ALLOCATIONS,
	LIST_PROPOSALS,
	GDPR_CLASSIFICATIONS,
	ACCESS_LEVELS,
	PROJECT_STATUS_COMPLETED,
	QUERY_PARAM_PROPOSAL,
	QUERY_PARAM_DRAFT,
	ALLOCATION_MAX_PERCENT,
} from "../../../utils/constants.js";

import { getAppSiteApi } from "../../../utils/app-state.js";
import { createUmbrellaPicker, seedUmbrellaCurrent } from "../../../utils/umbrella-picker.js";
import {
	fetchAllDelegations,
	deriveUserScopes,
	canValidateProposal,
} from "../../../utils/access-control.js";

import {
	createLabeledField,
	createFormSection,
	createFormRow,
	createMultiPersonPicker,
	createGroupMemberPicker,
	optionToUserIdentity,
	userIdentityToOption,
	resetPeoplePickerToStored,
	comboValue,
	buildSubCategoryChildren,
	bindSubCategoryToCategory,
	toIdentityList,
	focusFirstRequired,
	createGdprDescriptionBlock,
} from "../../../utils/form-helpers.js";

import { buildProjectPayload } from '../../../utils/project-payload-builder.js';
import { loadDefinitions, getSubCategoryOptions } from '../../../utils/definitions.js';
import { loadScopes, getUserScopeOptions, getP4PMemberOptions, isP4PMember, getDefaultUserScope } from '../../../utils/scopes.js';
import { serializeProjectDraft, saveDraft, loadDraftById, attemptDraftDeletion as _attemptDraftDeletion } from '../../../utils/drafts.js';
import { consumeQueryParam } from '../../../utils/query-params.js';
import { getFieldHint } from '../../../utils/field-descriptions.js';
import { buildAllocationPayload } from '../../../utils/allocations.js'
import { accessLevelLabel } from '../../../utils/display-helpers.js';

export default defineRoute(async (config) => {
	config.setRouteTitle("Create Project");

	// Step definitions — 4 real steps, unchanged
	const STEP_NAMES = ["Role", "Details", "Governance", "Capacity"];
	const TOTAL_STEPS = STEP_NAMES.length; // 4

	// -- Data fetch --

	const siteApi = getAppSiteApi();
	const user = new CurrentUser();

	// A4: read proposal UUID from query params before async fetch.
	// consumeQueryParam strips it immediately so stale ?proposal= cannot leak into
	// later navigations (SPARC Router fragment-only URLs inherit the existing ?search).
	const proposalUuid = consumeQueryParam(QUERY_PARAM_PROPOSAL);

	// Draft resume: read and immediately strip the draftId query param so it cannot
	// leak into later navigations (SPARC Router fragment-only URLs inherit ?search).
	const rawDraftId = consumeQueryParam(QUERY_PARAM_DRAFT);
	const incomingDraftId = rawDraftId ? parseInt(rawDraftId, 10) : null;
	// Mutable draft state: set after first save, used for subsequent saves/updates
	let activeDraftId   = incomingDraftId;
	let activeDraftEtag = null;

	const [defs, scopeItems, delegations, rawProposalResult] = await Promise.all([
		loadDefinitions(siteApi),
		loadScopes(siteApi),
		fetchAllDelegations(siteApi),
		// Fetch proposal in parallel — permission check happens after scopes are loaded
		proposalUuid
			? siteApi.list(LIST_PROPOSALS).getItemByUUID(proposalUuid).catch(err => {
				console.error('[projects/new] failed to fetch proposal', { proposalUuid, err });
				return [];
			})
			: Promise.resolve(null),
	]);

	const umbrellaCtx = {
		siteApi,
		userEmail: user.get('email'),
		siteAccessLevel: user.accessLevel,
		delegations,
		userScopes: deriveUserScopes(scopeItems, user.get('email')),
		excludeUuid: undefined,
	};

	// A4: resolve prefill proposal (after scopes loaded so canValidateProposal works)
	let prefillProposal = null;
	let prefillNotice = '';

	if (proposalUuid) {
		if (!canValidateProposal(user.accessLevel, umbrellaCtx.userScopes)) {
			console.warn('[projects/new] user cannot validate proposals', { proposalUuid });
			Toast.warning('You do not have permission to convert proposals to projects. Opening a blank form.');
		} else if (!rawProposalResult?.length) {
			console.warn('[projects/new] proposal not found or fetch failed', { proposalUuid });
			if (rawProposalResult !== null) {
				// fetch succeeded but no item (not a fetch error)
				Toast.warning('Proposal not found. Opening a blank form.');
			}
		} else {
			prefillProposal = rawProposalResult[0];
			prefillNotice = `From proposal: ${prefillProposal.Title}`;
		}
	}

	// PM Members picker options come from the P4P scope Members (allocation pool).
	const pmMemberOptions = getP4PMemberOptions(scopeItems);
	const projectTypes = defs.get('ProjectTypes');
	const techProjects = defs.get('TechProjects');
	const techPhases = defs.get('TechPhases');
	const projectStatuses = defs.get('ProjectStatuses').filter(s => s !== PROJECT_STATUS_COMPLETED);
	const businessLines = defs.get('BusinessLines');
	const pmScopeOptions = getUserScopeOptions(scopeItems, user.get('email'), user.accessLevel);

	// A4: computed prefill values (mutate projectTypes/businessLines if needed)
	const prefillProjectTypeValue = prefillProposal?.ProjectType || '';
	if (prefillProjectTypeValue && !projectTypes.includes(prefillProjectTypeValue)) {
		projectTypes.push(prefillProjectTypeValue);
	}
	const prefillBusinessLineValue = prefillProposal?.BusinessLine || '';
	if (prefillBusinessLineValue && !businessLines.includes(prefillBusinessLineValue)) {
		businessLines.push(prefillBusinessLineValue);
	}
	// Status: use proposal's status if valid, else 'In Progress'
	const defaultStatus = (prefillProposal?.Status && projectStatuses.includes(prefillProposal.Status))
		? prefillProposal.Status
		: 'In Progress';

	// -- Draft pre-population (resume flow) --
	// If the wizard was opened with ?draftId=N, load the stored payload and use
	// it to pre-populate fields. Draft values override proposal prefill (they
	// represent the user's own previous edits, which are more recent).

	let draftPrefill = null;
	if (incomingDraftId) {
		const draftResult = await loadDraftById(siteApi, user.get('email'), incomingDraftId, '[projects/new]');
		if (draftResult) {
			activeDraftEtag = draftResult.etag;
			draftPrefill = draftResult.payload;
		} else {
			Toast.warning('Draft could not be loaded. Opening a blank form.');
			activeDraftId = null;
		}
	}

	// Convenience shorthand -- draft fields (empty object when no draft)
	const dpf = draftPrefill?.fields ?? {};

	// -- State --

	// Draft role (if any) overrides the initial empty value so the wizard starts on the right step.
	const userType = new FormField({ value: draftPrefill?.role ?? "" }); // "Leading" | "Contributing"

	// Step 2 -- Charter fields (shared between Leading and Contributing)
	// Draft values take priority; proposal prefill (A4) is the fallback.
	const projectNameField = new FormField({ value: dpf.projectName      || prefillProposal?.Title   || "" });
	const contextField     = new FormField({ value: dpf.context          || prefillProposal?.Context || "" });
	const objectivesField  = new FormField({ value: dpf.objectives       || "" });
	const startDateField   = new FormField({ value: dpf.startDate        || "" });
	const expectedEndDateField = new FormField({ value: dpf.expectedEndDate || "" });

	// Step 2 -- Leading-only fields
	const pmOwnerField = new FormField({ value: dpf.pmOwner    || "" });
	const umbrellaField= new FormField({ value: dpf.umbrella   || "" });
	const gdprField    = new FormField({ value: dpf.gdpr       || { label: 'Contact Information (CPD)', value: 'Contact Information (CPD)' } });
	const accessLevelField = new FormField({ value: dpf.accessLevel || { label: 'Internal', value: 'Internal' } });
	accessLevelField.subscribe((val) => {
		const selected = typeof val === 'object' && val?.value ? val.value : val;
		if (selected === 'Confidential') {
			Toast.warning('Confidential access is permanent and cannot be changed after creation', { duration: 6000, autoClose: true });
		}
	});

	// Tech fields (conditional on projectType === 'Tech')
	// Draft prefill takes priority over blank default.
	const techProjectField = new FormField({ value: dpf.techProject || "" });
	const techPhaseField   = new FormField({ value: dpf.techPhase   || "" });

	// A4: build tech combo instances before the container so buildTechFields() works
	const techProjectCombo = new ComboBox(techProjectField, techProjects, {
		allowFiltering: false,
		placeholder: "Select tech project",
	});

	const techPhaseCombo = new ComboBox(techPhaseField, techPhases, {
		allowFiltering: false,
		placeholder: "Select tech phase",
	});

	function buildTechFields() {
		return [
			createFormRow([
				createLabeledField("Tech Project", techProjectCombo, false, getFieldHint('project.charter', 'techProject')),
				createLabeledField("Tech Phase", techPhaseCombo, false, getFieldHint('project.charter', 'techPhase')),
			]),
		];
	}

	// Resolve effective initial category:
	// draft > proposal prefill > ''
	const effectiveInitialCategory = (() => {
		const draftCat = typeof dpf.projectType === 'object' ? dpf.projectType?.value : (dpf.projectType || '');
		return draftCat || prefillProjectTypeValue || '';
	})();

	// Initial tech container: visible when the effective initial category is 'Tech'
	const techFieldsContainer = new Container(
		effectiveInitialCategory === 'Tech' ? buildTechFields() : [],
		{ class: "app-tech-fields" }
	);

	// Sub Category field (conditional on selected category having sub categories)
	const subCategoryField = new FormField({ value: dpf.subCategory || "" });

	// Initial sub category container reflects the effective initial category
	const subCategoryContainer = new Container(
		buildSubCategoryChildren(subCategoryField, getSubCategoryOptions(defs.subCategoryMap, effectiveInitialCategory)),
		{ class: "app-subcategory-field" }
	);

	// projectTypeField: draft > proposal prefill
	const effectiveProjectTypeOption = dpf.projectType
		|| (prefillProjectTypeValue ? { label: prefillProjectTypeValue, value: prefillProjectTypeValue } : "");
	const projectTypeField = new FormField({ value: effectiveProjectTypeOption });
	projectTypeField.subscribe((val) => {
		if (val?.value === "Tech") {
			techFieldsContainer.children = buildTechFields();
		} else {
			techFieldsContainer.children = [];
		}
	});

	// Sub category kept in sync with category. initialParent reflects the effective
	// initial category so the guard prevents clearing a pre-loaded sub category.
	bindSubCategoryToCategory({
		categoryField: projectTypeField,
		subCategoryField,
		container: subCategoryContainer,
		subCategoryMap: defs.subCategoryMap,
		initialParent: effectiveInitialCategory,
	});

	// Step 3 -- Governance fields
	// Draft > proposal prefill for businessLine
	const effectiveBusinessLine = dpf.businessLine
		|| (prefillBusinessLineValue ? { label: prefillBusinessLineValue, value: prefillBusinessLineValue } : "");
	const businessLineField = new FormField({ value: effectiveBusinessLine });
	const productField = new FormField({ value: dpf.product || "" });

	// Sponsors: draft array > proposal single identity > []
	const prefillSponsorIdentity = prefillProposal?.Sponsor;
	const proposalInitialSponsors = (prefillSponsorIdentity && prefillSponsorIdentity.email)
		? [{ email: prefillSponsorIdentity.email, displayName: prefillSponsorIdentity.displayName || '' }]
		: [];
	const initialSponsors = (Array.isArray(dpf.sponsors) && dpf.sponsors.length > 0)
		? dpf.sponsors
		: proposalInitialSponsors;
	const sponsorsField    = new FormField({ value: initialSponsors });
	const stakeholdersField= new FormField({ value: Array.isArray(dpf.stakeholders) ? dpf.stakeholders : [] });
	const pmMembersField   = new FormField({ value: Array.isArray(dpf.pmMembers) ? dpf.pmMembers : [] });

	// Status: draft > proposal prefill > 'In Progress'
	const draftStatus = dpf.status;
	const statusField = new FormField({
		value: draftStatus || { label: defaultStatus, value: defaultStatus },
	});

	// pmScope: draft > proposal prefill > default user scope
	const draftPmScope = dpf.pmScope;
	const proposalPmScope = prefillProposal?.PMScope
		? { label: prefillProposal.PMScope, value: prefillProposal.PMScope }
		: (getDefaultUserScope(scopeItems, user.get('email')) || "");
	const pmScopeField = new FormField({ value: draftPmScope || proposalPmScope });

	// A1: P4P PM field for Contributing projects (single-select ComboBox from P4P members)
	const p4pPmField = new FormField({ value: dpf.p4pPm || "" });

	// A1: P4P PM container — shown only for Contributing
	const p4pPmContainer = new Container([], { class: 'app-p4ppm-container' });
	function buildP4pPmChildren() {
		return [createLabeledField('P4P PM', new ComboBox(p4pPmField, pmMemberOptions, {
			allowFiltering: true,
			placeholder: 'Select P4P PM',
		}), true, getFieldHint('project.governance', 'p4pPm'))];
	}

	// SPOC field — Contributing only, AD-wide PeoplePicker, optional
	const spocField = new FormField({ value: dpf.spoc || '' });
	const spocContainer = new Container([], { class: 'app-spoc-container' });
	function buildSpocChildren() {
		const spocPicker = new PeoplePicker(spocField, { placeholder: 'Search for SPOC' });
		// Seed dataset from stored value (draft resume) so the selection is visible.
		const storedSpocIdentity = spocField.value?.value;
		if (storedSpocIdentity?.email) {
			resetPeoplePickerToStored(spocPicker, spocField, storedSpocIdentity);
		}
		return [
			createLabeledField('SPOC', spocPicker, false, getFieldHint('project.governance', 'spoc')),
		];
	}

	userType.subscribe((role) => {
		p4pPmContainer.children = role === 'Contributing' ? buildP4pPmChildren() : [];
		spocContainer.children = role === 'Contributing' ? buildSpocChildren() : [];
	});

	// Allocation field — own allocation (P4P members in step 4), percent units (0-100).
	// Draft backward-compat: drafts saved before this change stored 0-1 FTE fractions;
	// treat a stored value > 0 and <= 1 as a legacy fraction and convert to percent.
	const _draftAlloc = dpf.allocation ?? 0
	const _initAlloc = (_draftAlloc > 0 && _draftAlloc <= 1) ? _draftAlloc * 100 : _draftAlloc
	const allocationField = new FormField({ value: _initAlloc });

	// A3: Map email -> FormField for PM Member allocation values (persists across back/forth)
	const memberAllocFields = new Map();

	// -- Components --

	const projectTypeCombo = new ComboBox(projectTypeField, projectTypes, {
		allowFiltering: false,
		allowCreate: true,
		placeholder: "Select category",
	});

	// -------------------------------------------------------------------------
	// Filled-field counter (for step 2 footer "N of 10 fields filled")
	// -------------------------------------------------------------------------

	const LEADING_FIELD_COUNT = 10;
	const CONTRIBUTING_FIELD_COUNT = 6;

	function countFilledFields() {
		const isLeading = userType.value === "Leading";
		const fields = isLeading
			? [
				projectNameField, pmOwnerField, contextField, objectivesField,
				projectTypeField, accessLevelField, gdprField, umbrellaField,
				startDateField, expectedEndDateField,
			]
			: [
				projectNameField, contextField, objectivesField,
				projectTypeField, startDateField, expectedEndDateField,
			];
		return fields.filter(f => {
			const v = f.value;
			if (!v) return false;
			if (typeof v === 'string') return v.trim().length > 0;
			if (typeof v === 'object' && 'value' in v) return !!v.value;
			return true;
		}).length;
	}

	function totalFieldCount() {
		return userType.value === "Leading" ? LEADING_FIELD_COUNT : CONTRIBUTING_FIELD_COUNT;
	}

	// -------------------------------------------------------------------------
	// Step 2 header band (title + role recap + A4 proposal notice)
	// -------------------------------------------------------------------------

	function buildStep2Header() {
		const roleText = userType.value || 'Leading';
		const roleDisplay = new Container([
			new Text('Role: ', { type: 'span', class: 'app-step2-role-label' }),
			new Text(roleText, { type: 'span', class: 'app-step2-role-value' }),
			new Text('·', { type: 'span', class: 'app-step2-role-sep' }),
			new Button('change', {
				class: 'app-step2-role-change',
				onClickHandler: () => {
					wizard.setViewByIndex(0);
				},
			}),
		], { class: 'app-step2-role-recap' });

		const headerChildren = [
			new Text('New project', { type: 'h1', class: 'app-step2-title' }),
			roleDisplay,
		];

		// A4: show proposal notice when wizard was opened from a proposal
		if (prefillNotice) {
			headerChildren.push(new Text(prefillNotice, { type: 'span', class: 'app-proposal-notice' }));
		}

		return new Container(headerChildren, { class: 'app-step2-header' });
	}

	// -------------------------------------------------------------------------
	// Step 2 sticky footer
	// -------------------------------------------------------------------------

	const filledCountText = new Text('', { type: 'span', class: 'app-step2-filled-count' });

	function updateFilledCount() {
		const filled = countFilledFields();
		const total = totalFieldCount();
		filledCountText.children = [`${filled} of ${total} fields filled`];
	}

	// Subscribe all charter fields to update count
	[
		projectNameField, pmOwnerField, contextField, objectivesField,
		projectTypeField, accessLevelField, gdprField, umbrellaField,
		startDateField, expectedEndDateField,
	].forEach(f => f.subscribe(updateFilledCount));

	// -------------------------------------------------------------------------
	// Charter field builders (step 2)
	// -------------------------------------------------------------------------

	function buildPmSections() {
		// PeoplePicker shows a selection only when the option exists in its dataset
		// (empty by default -- it populates from AD search on type). When the field
		// is already set (e.g. the current user auto-filled for Leading), seed the
		// dataset so the selection is visible without an AD round-trip.
		const pmOwnerPicker = new PeoplePicker(pmOwnerField, { placeholder: "Select project manager" });
		// Seed dataset so a pre-set value (auto-fill or draft) is visually reflected.
		// For auto-fill the FormField value is already a ComboBoxOptionProps;
		// for draft it also is -- but resetPeoplePickerToStored takes the inner UserIdentity.
		const storedPmIdentity = pmOwnerField.value?.value;
		if (storedPmIdentity?.email) {
			resetPeoplePickerToStored(pmOwnerPicker, pmOwnerField, storedPmIdentity);
		}

		return [
			// Card 1: Project info
			new Container([
				new Container([
					new Text('Project info', { type: 'h2', class: 'app-step2-card__heading' }),
				], { class: 'app-step2-card__heading-row' }),
				createLabeledField(
					"Project name",
					new TextInput(projectNameField, { placeholder: "Project name" }),
					true,
					getFieldHint('project.charter', 'projectName'),
				),
				createLabeledField(
					"Project manager",
					pmOwnerPicker,
					true,
					getFieldHint('project.charter', 'projectManager'),
				),
				createLabeledField(
					"Context",
					new TextArea(contextField, { placeholder: "What problem does this project address?" }),
					false,
					getFieldHint('project.charter', 'context'),
				),
				createLabeledField(
					"Objectives",
					new TextArea(objectivesField, { placeholder: "What does success look like, measurably?" }),
					false,
					getFieldHint('project.charter', 'objectives'),
				),
			], { class: 'app-step2-card app-form-section' }),

			// Card 2: Classification
			new Container([
				new Container([
					new Text('Classification', { type: 'h2', class: 'app-step2-card__heading' }),
				], { class: 'app-step2-card__heading-row' }),
				createLabeledField("Category *", projectTypeCombo, false, getFieldHint('project.charter', 'category')),
				subCategoryContainer,
				createLabeledField(
					"Access level *",
					new ComboBox(
						accessLevelField,
						user.accessLevel === 'ADMIN'
							? ACCESS_LEVELS.map(v => ({ label: accessLevelLabel(v), value: v }))
							: ACCESS_LEVELS.filter(l => l !== 'Confidential').map(v => ({ label: accessLevelLabel(v), value: v })),
						{
							allowFiltering: false,
							placeholder: "Select access level",
						},
					),
					false,
					getFieldHint('project.charter', 'accessLevel'),
				),
				createLabeledField(
					"GDPR classification *",
					new ComboBox(gdprField, GDPR_CLASSIFICATIONS, {
						allowFiltering: false,
						placeholder: "Select classification",
					}),
					false,
					getFieldHint('project.charter', 'gdprClassification'),
				),
				createGdprDescriptionBlock(gdprField),
				techFieldsContainer,
				createLabeledField(
					"Umbrella Project",
					(() => {
						const up = createUmbrellaPicker(umbrellaField, umbrellaCtx);
						// Seed from draft value so the stored selection is visible
						// without the user having to retype a search query.
						if (dpf.umbrella?.value && dpf.umbrella?.label) {
							seedUmbrellaCurrent(up, umbrellaField, dpf.umbrella);
						}
						return up;
					})(),
					false,
					getFieldHint('project.charter', 'umbrellaProject'),
				),
			], { class: 'app-step2-card app-form-section' }),

			// Card 3: Timeline + before-you-continue panel
			new Container([
				new Container([
					new Text('Timeline', { type: 'h2', class: 'app-step2-card__heading' }),
				], { class: 'app-step2-card__heading-row' }),
				createLabeledField(
					"Start date *",
					new DateInput(startDateField, {
						placeholder: "Start date",
						format: "yyyy-mm-dd",
					}),
					false,
					getFieldHint('project.charter', 'startDate'),
				),
				createLabeledField(
					"Expected end date *",
					new DateInput(expectedEndDateField, {
						placeholder: "End date",
						format: "yyyy-mm-dd",
					}),
					false,
					getFieldHint('project.charter', 'expectedEndDate'),
				),
			], { class: 'app-step2-card app-form-section' }),
		];
	}

	function buildContributorSections() {
		return [
			// Card 1: Project info
			new Container([
				new Container([
					new Text('Project info', { type: 'h2', class: 'app-step2-card__heading' }),
				], { class: 'app-step2-card__heading-row' }),
				createLabeledField(
					"Project name",
					new TextInput(projectNameField, { placeholder: "Project name" }),
					true,
					getFieldHint('project.charter', 'projectName'),
				),
				createLabeledField(
					"Context",
					new TextArea(contextField, { placeholder: "What problem does this project address?" }),
					false,
					getFieldHint('project.charter', 'context'),
				),
				createLabeledField(
					"Objectives",
					new TextArea(objectivesField, { placeholder: "What does success look like, measurably?" }),
					false,
					getFieldHint('project.charter', 'objectives'),
				),
			], { class: 'app-step2-card app-form-section' }),

			// Card 2: Classification
			new Container([
				new Container([
					new Text('Classification', { type: 'h2', class: 'app-step2-card__heading' }),
				], { class: 'app-step2-card__heading-row' }),
				createLabeledField("Category *", projectTypeCombo, false, getFieldHint('project.charter', 'category')),
				subCategoryContainer,
				techFieldsContainer,
			], { class: 'app-step2-card app-form-section' }),

			// Card 3: Timeline
			new Container([
				new Container([
					new Text('Timeline', { type: 'h2', class: 'app-step2-card__heading' }),
				], { class: 'app-step2-card__heading-row' }),
				createLabeledField(
					"Start date *",
					new DateInput(startDateField, {
						placeholder: "Start date",
						format: "yyyy-mm-dd",
					}),
					false,
					getFieldHint('project.charter', 'startDate'),
				),
				createLabeledField(
					"Expected end date",
					new DateInput(expectedEndDateField, {
						placeholder: "End date",
						format: "yyyy-mm-dd",
					}),
					false,
					getFieldHint('project.charter', 'expectedEndDate'),
				),
			], { class: 'app-step2-card app-form-section' }),
		];
	}

	// Mutable charter container (swapped on role change)
	const charterBodyContainer = new Container([], { class: 'app-step2-body' });
	// Persistent "New project" header band: lives at page level (not inside a
	// single step view) so it shows on every step after step 1. Hidden on step 1.
	// When resuming a draft that already has a role set, the wizard starts on
	// the Details step (index 1) rather than the Role step (index 0). The flag
	// controls the initial CSS visibility of the two footer variants and the
	// step-2 header band so they render correctly on the first paint.
	const isResumingPastStep1 = !!draftPrefill?.role;

	const step2HeaderContainer = new Container([], { class: isResumingPastStep1 ? 'app-step2-header-wrapper' : 'app-step2-header-wrapper app-hidden' });

	function updateStep2View() {
		const sections = userType.value === "Leading"
			? buildPmSections()
			: buildContributorSections();
		charterBodyContainer.children = sections;
		updateFilledCount();
	}

	// A4: updateCharterFields uses the computed defaultStatus so a prefilled status
	// is not clobbered when the user switches roles.
	function updateCharterFields() {
		if (userType.value === "Leading") {
			// Auto-populate PM with the current user only when no value is already set.
			// This preserves a draft-prefilled PM and also avoids clobbering an explicitly
			// edited value when the user toggles between roles.
			if (!pmOwnerField.value) {
				pmOwnerField.value = {
					label: user.get('displayName'),
					value: { email: user.get('email'), displayName: user.get('displayName') },
				};
			}
			statusField.value = { label: defaultStatus, value: defaultStatus };
		} else {
			statusField.value = { label: defaultStatus, value: defaultStatus };
		}
		updateStep2View();
	}

	// -------------------------------------------------------------------------
	// Step 1: Role selection (choice cards)
	// -------------------------------------------------------------------------

	function buildRoleCard(roleValue, title, body, isSelected) {
		const indicatorClass = isSelected
			? 'app-role-card__indicator app-role-card__indicator--selected'
			: 'app-role-card__indicator';
		const indicatorContent = isSelected ? '✓' : '';
		const indicator = new Container(
			[new Text(indicatorContent, { type: 'span' })],
			{ class: indicatorClass }
		);

		return new Container([
			new Container([
				new Text(title, { type: 'span', class: 'app-role-card__title' }),
				indicator,
			], { class: 'app-role-card__top' }),
			new Text(body, { type: 'p', class: 'app-role-card__body' }),
		], {
			class: isSelected
				? 'app-role-card app-role-card--selected'
				: 'app-role-card',
			onClickHandler: () => {
				userType.value = roleValue;
				updateCharterFields();
				// Refresh both cards' appearance
				roleCardsContainer.children = buildRoleCards();
			},
		});
	}

	function buildRoleCards() {
		const current = userType.value;
		return [
			buildRoleCard(
				'Leading',
				'Leading',
				'My team owns delivery. I set the charter, dates and access level.',
				current === 'Leading'
			),
			buildRoleCard(
				'Contributing',
				'Contributing',
				'Another team leads. I record my contribution and link to their project.',
				current === 'Contributing'
			),
		];
	}

	const roleCardsContainer = new Container(buildRoleCards(), { class: 'app-role-cards' });

	const step1 = new View([
		new Container([
			new Text(
				'Are you leading this project or contributing to it?',
				{ type: 'h1', class: 'app-step1-question' }
			),
			new Text(
				'Your answer decides which fields you own. Contributing projects inherit dates and access from the leading team.',
				{ type: 'p', class: 'app-step1-subtext' }
			),
		], { class: 'app-step1-intro' }),
		roleCardsContainer,
	], { class: 'app-step1-view' });

	// -------------------------------------------------------------------------
	// Step 2: Project details (3-column grid)
	// -------------------------------------------------------------------------

	const step2 = new View([
		charterBodyContainer,
	], { class: 'app-step2-view' });

	// -------------------------------------------------------------------------
	// Step 3: Governance (existing logic, consistent styling)
	// -------------------------------------------------------------------------

	const step3 = new View([
		new Container([
			new Container([
				createFormSection("Organization", [
					createFormRow([
						createLabeledField(
							"Business Line",
							new ComboBox(businessLineField, businessLines, {
								allowFiltering: true,
								allowCreate: true,
								placeholder: "Select or create business line",
							}),
							false,
							getFieldHint('project.governance', 'businessLine'),
						),
						createLabeledField(
							"Product",
							new TextInput(productField, { placeholder: "Product name" }),
							false,
							getFieldHint('project.governance', 'product'),
						),
					]),
					createLabeledField(
						"Status *",
						new ComboBox(statusField, projectStatuses, {
							allowFiltering: false,
							placeholder: "Select status",
						}),
						false,
						getFieldHint('project.governance', 'status'),
					),
					createLabeledField(
						pmScopeOptions.length > 0 ? "PM Scope *" : "PM Scope",
						new ComboBox(pmScopeField, pmScopeOptions, {
							allowFiltering: false,
							placeholder: "Select PM Scope",
							isDisabled: pmScopeOptions.length === 0,
						}),
						false,
						pmScopeOptions.length === 0
							? getFieldHint('project.governance', 'pmScopeNoScope')
							: getFieldHint('project.governance', 'pmScope'),
					),
				]),
				createFormSection("People", [
					// A2: multi-person sponsor picker instead of single PeoplePicker
					createMultiPersonPicker("Sponsors", sponsorsField, false, { description: getFieldHint('project.governance', 'sponsors') }),
					createMultiPersonPicker("Stakeholders", stakeholdersField, false, { description: getFieldHint('project.governance', 'stakeholders') }),
					createGroupMemberPicker("PM Members", pmMembersField, pmMemberOptions, false, { description: getFieldHint('project.governance', 'pmMembers') }),
					// A1: P4P PM container — dynamically shown for Contributing role
					p4pPmContainer,
					// SPOC container — dynamically shown for Contributing role
					spocContainer,
				]),
			], { class: "app-sections-row" }),
		], { class: "app-wizard-step-body" }),
	]);

	// -------------------------------------------------------------------------
	// Step 4: Capacity (A3: dynamic PM Member allocations)
	// -------------------------------------------------------------------------

	// Capacity allocation step is available for P4P scope members (allocation pool).
	const isPmGroupMember = isP4PMember(scopeItems, user.get('email'));

	const step4BodyContainer = new Container([], { class: "app-wizard-step-body" });

	/**
	 * Rebuild step 4 content based on current role and PM selection.
	 * Called each time the user enters step 4 so changes in steps 2-3 are reflected.
	 * A3: if Leading && PM == current user, show inputs per PM Member (excl. current user).
	 */
	function buildStep4View() {
		const isLeading = userType.value === 'Leading';
		const pmIdentity = optionToUserIdentity(pmOwnerField.value);
		const pmEmail = pmIdentity?.email || '';
		const p4pPmIdentity = !isLeading ? optionToUserIdentity(p4pPmField.value) : null;
		const isCurrentUserP4pPm = !isLeading && (p4pPmIdentity?.email || '').toLowerCase() === user.get('email').toLowerCase();
		const isCurrentUserPm = (isLeading && pmEmail.toLowerCase() === user.get('email').toLowerCase()) || isCurrentUserP4pPm;

		const members = Array.isArray(pmMembersField.value) ? pmMembersField.value : [];
		const currentUserEmailLower = user.get('email').toLowerCase();

		// Drop map entries for members no longer in the list
		const memberEmailsSet = new Set(members.map(m => m.email.toLowerCase()));
		for (const email of memberAllocFields.keys()) {
			if (!memberEmailsSet.has(email.toLowerCase())) {
				memberAllocFields.delete(email);
			}
		}

		const showOwnInput = isPmGroupMember;
		const showMemberInputs = isCurrentUserPm && members.some(m => m.email.toLowerCase() !== currentUserEmailLower);

		if (!showOwnInput && !isCurrentUserPm) {
			step4BodyContainer.children = [
				new Text(
					'Capacity allocation is available for P4P scope members and for the designated project manager setting their team\'s allocations.',
					{ type: 'p', class: 'app-empty-state' }
				),
			];
			return;
		}

		const allocChildren = [];

		if (showOwnInput) {
			allocChildren.push(
				createLabeledField(
					'Your allocation (%)',
					new NumberInput(allocationField, { step: 5, min: 0, max: ALLOCATION_MAX_PERCENT }),
				),
				new Text(`Share of your time on this project, 0 to ${ALLOCATION_MAX_PERCENT}%. Leave 0 for no allocation.`, {
					type: 'p', class: 'app-field-hint',
				}),
			);
		}

		if (isCurrentUserPm) {
			const memberRows = members
				.filter(m => m.email.toLowerCase() !== currentUserEmailLower)
				.map(m => {
					if (!memberAllocFields.has(m.email)) {
						memberAllocFields.set(m.email, new FormField({ value: 0 }));
					}
					const field = memberAllocFields.get(m.email);
					return createLabeledField(
						m.displayName || m.email,
						new NumberInput(field, { step: 5, min: 0, max: ALLOCATION_MAX_PERCENT }),
					);
				});

			if (memberRows.length > 0) {
				allocChildren.push(
					new Text('PM Member allocations', { type: 'p', class: 'app-field-label' }),
					...memberRows,
				);
			} else {
				allocChildren.push(
					new Text('Add PM Members in step 3 to set their allocations.', {
						type: 'p', class: 'app-field-hint',
					}),
				);
			}
		}

		step4BodyContainer.children = [
			createFormSection('Staffing Allocation', allocChildren),
		];
	}

	const step4 = new View([step4BodyContainer]);

	// -------------------------------------------------------------------------
	// Navigation buttons
	// -------------------------------------------------------------------------

	// Two separate Cancel instances — one per footer (only one footer visible at a time)
	const cancelBtnStep1 = new Button("Cancel", {
		class: 'app-btn-secondary',
		onClickHandler: () => Router.navigateTo("/"),
	});

	const cancelBtnStep2 = new Button("Cancel", {
		class: 'app-btn-danger-outline',
		onClickHandler: () => Router.navigateTo("/"),
	});

	const prevBtn = new Button("Previous", {
		class: 'app-btn-secondary',
		onClickHandler: () => {
			const idx = wizard.currentViewIndex;
			if (idx > 0) wizard.setViewByIndex(idx - 1);
		},
	});

	// -------------------------------------------------------------------------
	// Per-step required field validation
	// -------------------------------------------------------------------------

	function validateStep2Fields() {
		const isLeading = userType.value === 'Leading';
		if (isLeading) {
			return !focusFirstRequired([
				{ field: projectNameField, label: 'Project name' },
				{ field: pmOwnerField, label: 'Project manager', test: v => !!(v?.value?.email || v?.email) },
				{ field: projectTypeField, label: 'Category', test: v => !!comboValue(v) },
				{ field: startDateField, label: 'Start date' },
				{ field: expectedEndDateField, label: 'Expected end date' },
				{ field: accessLevelField, label: 'Access level', test: v => !!comboValue(v) },
				{ field: gdprField, label: 'GDPR classification', test: v => !!comboValue(v) },
			]);
		}
		return !focusFirstRequired([
			{ field: projectNameField, label: 'Project name' },
			{ field: projectTypeField, label: 'Category', test: v => !!comboValue(v) },
			{ field: startDateField, label: 'Start date' },
		]);
	}

	function validateStep3Fields() {
		const checks = [
			{ field: statusField, label: 'Status', test: v => !!comboValue(v) },
		];
		if (pmScopeOptions.length > 0) {
			checks.push({ field: pmScopeField, label: 'PM scope', test: v => !!comboValue(v) });
		}
		if (userType.value === 'Contributing') {
			checks.unshift({ field: p4pPmField, label: 'P4P PM', test: v => !!comboValue(v) });
		}
		return !focusFirstRequired(checks);
	}

	const saveDraftBtn = new Button('Save as draft', {
		class: 'app-btn-secondary',
		onClickHandler: () => handleSaveAsDraft(),
	});

	const nextBtn = new Button("Next", {
		class: 'app-btn-primary',
		onClickHandler: () => {
			const idx = wizard.currentViewIndex;

			// Step 1: require a role selection before advancing
			if (idx === 0) {
				if (!userType.value) {
					Toast.error("Please select a role to continue.", { duration: 4000, autoClose: true });
					return;
				}
			}

			// Step 2: validate all required charter fields
			if (idx === 1) {
				if (!validateStep2Fields()) return;
			}

			// Step 3: validate governance required fields
			if (idx === 2) {
				if (!validateStep3Fields()) return;
			}

			if (idx === TOTAL_STEPS - 1) {
				handleSubmit();
			} else {
				wizard.setViewByIndex(idx + 1);
			}
		},
	});

	// Footer layout differs per step:
	// - Step 1: centred Cancel + Continue (no Previous, no filled-count)
	// - Step 2+: sticky footer with Cancel (danger-outline), filled-count, Previous, Next

	const step1Footer = new Container([
		new Container([cancelBtnStep1], { class: 'app-step1-cancel-wrap' }),
		new Button("Continue", {
			class: 'app-btn-primary app-step1-continue-btn',
			onClickHandler: () => {
				if (!userType.value) {
					Toast.error("Please select a role to continue.", { duration: 4000, autoClose: true });
					return;
				}
				updateCharterFields();
				wizard.setViewByIndex(1);
			},
		}),
	], { class: isResumingPastStep1 ? 'app-step1-footer app-hidden' : 'app-step1-footer' });

	// Initially hidden — revealed when wizard moves past step 1
	const step2Footer = new Container([
		new Container([cancelBtnStep2, filledCountText], { class: 'app-step2-footer__left' }),
		new Container([saveDraftBtn, prevBtn, nextBtn], { class: 'app-step2-footer__right' }),
	], { class: isResumingPastStep1 ? 'app-step2-footer' : 'app-step2-footer app-hidden' });

	// -------------------------------------------------------------------------
	// ViewSwitcher setup
	// -------------------------------------------------------------------------

	const wizardTarget = new Container([], { id: "wizard-target" });

	const wizard = new ViewSwitcher(
		[
			["step-1", step1],
			["step-2", step2],
			["step-3", step3],
			["step-4", step4],
		],
		{
			containerSelector: "#wizard-target",
			onRefreshHandler: () => {
				const idx = wizard.currentViewIndex;
				const isLastStep = idx === TOTAL_STEPS - 1;

				// Update Next/Submit label
				nextBtn.children = [isLastStep ? 'Submit' : 'Next'];

				// Update footer visibility via class toggling
				const isStep1 = idx === 0;
				if (isStep1) {
					step1Footer.instance?.removeClass('app-hidden');
					step2Footer.instance?.addClass('app-hidden');
				} else {
					step1Footer.instance?.addClass('app-hidden');
					step2Footer.instance?.removeClass('app-hidden');
				}

				// "New project" header band: hidden on step 1, shown on every later
				// step (rebuilt each time so the role recap reflects the current role).
				if (isStep1) {
					step2HeaderContainer.instance?.addClass('app-hidden');
				} else {
					// Set children FIRST: the .children setter triggers _refresh(),
					// which re-serializes from the component's internal class list
					// (still carrying app-hidden). removeClass must run AFTER so it is
					// the last DOM op and the band actually becomes visible.
					step2HeaderContainer.children = [buildStep2Header()];
					step2HeaderContainer.instance?.removeClass('app-hidden');
				}

				// Rebuild the step-2 charter body + filled-count only on the details step
				if (idx === 1) {
					updateStep2View();
					updateFilledCount();
				}

				// A3: Rebuild step 4 content when entering capacity step so changes
				// from step 2 (PM) and step 3 (PM Members) are reflected.
				if (idx === 3) {
					buildStep4View();
				}

				// Previous is hidden on step 1 (handled via separate footer)
				prevBtn.isDisabled = idx <= 0;
			},
		},
	);

	// -------------------------------------------------------------------------
	// Draft step restore
	// -------------------------------------------------------------------------

	// When resuming a draft that already has a role, start on the Details step
	// (index 1) so the user does not have to re-select a role they already chose.
	// updateCharterFields() populates charterBodyContainer with the right Leading /
	// Contributing sections (uses userType.value which was pre-set from dpf.role).
	// setViewByIndex(1) sets the ViewSwitcher's internal state so it renders at
	// index 1 on first paint -- the onRefreshHandler fires but instance is null at
	// this point, so the footer/header DOM ops are no-ops; the correct initial CSS
	// classes set above on step1Footer, step2Footer, and step2HeaderContainer are
	// what actually controls the first-render appearance.
	// Silent (no Toast, no focus) validators used only during draft resume to
	// determine the furthest step the saved data can support.
	function step2FieldsComplete() {
		if (userType.value === 'Leading') {
			return !!(projectNameField.value?.trim()) &&
				!!(pmOwnerField.value?.value?.email || pmOwnerField.value?.email) &&
				!!comboValue(projectTypeField.value) &&
				!!startDateField.value &&
				!!expectedEndDateField.value &&
				!!comboValue(accessLevelField.value) &&
				!!comboValue(gdprField.value)
		}
		return !!(projectNameField.value?.trim()) &&
			!!comboValue(projectTypeField.value) &&
			!!startDateField.value
	}

	function step3FieldsComplete() {
		if (!comboValue(statusField.value)) return false
		if (pmScopeOptions.length > 0 && !comboValue(pmScopeField.value)) return false
		if (userType.value === 'Contributing' && !comboValue(p4pPmField.value)) return false
		return true
	}

	if (isResumingPastStep1) {
		step2HeaderContainer.children = [buildStep2Header()];
		updateCharterFields();
		// Resume at the step the user was on when they saved, clamped to a valid
		// range (steps 1-3) and walked back to the first step with missing required
		// fields so the user is never placed on an incomplete step.
		const savedStep = typeof draftPrefill?.step === 'number'
			? Math.min(Math.max(draftPrefill.step, 1), TOTAL_STEPS - 1)
			: 1
		let targetStep = savedStep
		if (targetStep >= 2 && !step2FieldsComplete()) targetStep = 1
		if (targetStep >= 3 && !step3FieldsComplete()) targetStep = 2
		wizard.setViewByIndex(targetStep);
	}

	// -------------------------------------------------------------------------
	// Submit logic
	// -------------------------------------------------------------------------

	/**
	 * Re-fetch the prefill proposal and delete it.
	 * Rejects if the proposal cannot be found or the delete fails;
	 * the caller uses Promise.allSettled so this never breaks the submit flow.
	 */
	async function attemptProposalDeletion() {
		const freshResult = await siteApi.list(LIST_PROPOSALS).getItemByUUID(prefillProposal.UUID);
		if (!freshResult?.length) {
			throw new SystemError('ProposalDeletionNotFound', 'Proposal not found by UUID during deletion', { breaksFlow: false });
		}
		const fresh = freshResult[0];
		await siteApi.list(LIST_PROPOSALS).deleteItem(fresh.Id, fresh['odata.etag']);
	}

	function attemptDraftDeletion(draftId) {
		return _attemptDraftDeletion(siteApi, user.get('email'), draftId, '[projects/new]', 'project');
	}

	async function handleSaveAsDraft() {
		saveDraftBtn.isLoading = true;
		const loading = Toast.loading('Saving draft...');
		try {
			const payload = serializeProjectDraft({
				role:          userType.value,
				step:          wizard.currentViewIndex,
				projectName:   projectNameField.value,
				context:       contextField.value,
				objectives:    objectivesField.value,
				projectType:   projectTypeField.value,
				subCategory:   subCategoryField.value,
				techProject:   techProjectField.value,
				techPhase:     techPhaseField.value,
				startDate:     startDateField.value,
				expectedEndDate: expectedEndDateField.value,
				pmOwner:       pmOwnerField.value,
				umbrella:      umbrellaField.value,
				gdpr:          gdprField.value,
				accessLevel:   accessLevelField.value,
				businessLine:  businessLineField.value,
				product:       productField.value,
				sponsors:      sponsorsField.value,
				stakeholders:  stakeholdersField.value,
				pmMembers:     pmMembersField.value,
				status:        statusField.value,
				pmScope:       pmScopeField.value,
				p4pPm:         p4pPmField.value,
				spoc:          spocField.value,
				proposalUuid:  proposalUuid || '',
			});
			const { id, etag } = await saveDraft(siteApi, user, {
				draftId:   activeDraftId,
				draftEtag: activeDraftEtag,
				itemType:  'Project',
				payload,
			});
			activeDraftId   = id;
			activeDraftEtag = etag;
			loading.success('Draft saved');
		} catch (err) {
			console.error('[projects/new] save draft failed', err);
			if (err?.name === 'ConcurrencyConflict') {
				loading.error('Draft was modified elsewhere. Please reload and try again.');
			} else {
				loading.error('Could not save draft');
			}
		} finally {
			if (saveDraftBtn.isAlive) saveDraftBtn.isLoading = false;
		}
	}

	const loader = new Loader(new Text('Saving...'), { class: 'app-fullpage-loader' });

	async function handleSubmit() {
		// Re-validate all required fields (defence-in-depth for users who skipped
		// per-step validation by using the Previous button to go back).
		if (!validateStep2Fields()) return;
		if (!validateStep3Fields()) return;

		// CAP-7: one allocation can be at most 100%. NumberInput max is only an HTML
		// hint (typed values are not clamped), so check before anything is written.
		const allocValues = [allocationField.value, ...[...memberAllocFields.values()].map(f => f.value)];
		if (allocValues.some(v => Number(v) > ALLOCATION_MAX_PERCENT || Number(v) < 0)) {
			console.warn('[projects/new] allocation out of range, submit blocked', allocValues);
			Toast.error(`Allocations must be between 0 and ${ALLOCATION_MAX_PERCENT}%.`);
			return;
		}

		// Defence-in-depth: only ADMIN can create Confidential projects.
		// The ComboBox already hides 'Confidential' for non-admins; this guard
		// catches any path that bypasses the UI (e.g. programmatic field writes).
		const resolvedAccessLevel = userType.value === "Leading"
			? (comboValue(accessLevelField.value) || 'Internal')
			: 'Internal';
		if (resolvedAccessLevel === 'Confidential' && user.accessLevel !== 'ADMIN') {
			console.warn('[projects/new] non-admin attempted to create Confidential project', { userEmail: user.get('email') });
			Toast.error('Only administrators can create Confidential projects.');
			return;
		}

		const umbrellaRawLabel = umbrellaField.value?.label || ''
		const umbrellaLabel = umbrellaRawLabel.replace(/^\[(?:Program|Project)\]\s*/, '')
		const linkedProgramsUuid = umbrellaField.value?.value || ''
		const projectManagerIdentity = optionToUserIdentity(pmOwnerField.value)
		const p4pPmIdentity = optionToUserIdentity(p4pPmField.value)
		const spocIdentity = optionToUserIdentity(spocField.value)

		const { uuid, payload: data } = buildProjectPayload({
			role: userType.value,
			projectName: projectNameField.value,
			startDate: startDateField.value,
			expectedEndDate: expectedEndDateField.value,
			projectType: comboValue(projectTypeField.value),
			subCategory: comboValue(subCategoryField.value),
			techProject: comboValue(techProjectField.value),
			techPhase: comboValue(techPhaseField.value),
			status: comboValue(statusField.value) || 'In Progress',
			pmScope: comboValue(pmScopeField.value),
			context: contextField.value,
			objectives: objectivesField.value,
			businessLine: comboValue(businessLineField.value),
			product: productField.value,
			sponsors: sponsorsField.value,
			stakeholders: stakeholdersField.value,
			pmMembers: pmMembersField.value,
			accessLevel: resolvedAccessLevel,
			submittedBy: { email: user.get('email'), displayName: user.get('displayName') },
			// Leading-only
			projectManager: projectManagerIdentity || undefined,
			gdprClassification: comboValue(gdprField.value),
			umbrellaLabel,
			linkedProgramsUuid,
			// Contributing-only
			p4pPm: p4pPmIdentity || undefined,
			spoc: spocIdentity || undefined,
		})

		nextBtn.isLoading = true;
		loader.toggleLoader();
		try {
			await siteApi.list(LIST_PROJECTS).createItem(data);

			// A3: build allocation tasks
			const isLeading = userType.value === 'Leading';
			const pmIdentity = optionToUserIdentity(pmOwnerField.value);
			const pmEmail = pmIdentity?.email || '';
			const isCurrentUserPm = isLeading && pmEmail.toLowerCase() === user.get('email').toLowerCase();
			const currentUserEmailLower = user.get('email').toLowerCase();

			const allocationTasks = [];

			// Own allocation (P4P member gated — unchanged from before)
			if (isPmGroupMember && allocationField.value > 0) {
				allocationTasks.push({
					email: user.get('email'),
					displayName: user.get('displayName'),
					percent: allocationField.value,
				});
			}

			// PM Member allocations (Leading PM only, excluding current user)
			if (isCurrentUserPm) {
				const pmMembers = pmMembersField.value || [];
				for (const [email, field] of memberAllocFields) {
					if (field.value > 0 && email.toLowerCase() !== currentUserEmailLower) {
						const member = pmMembers.find(m => (m.email || '').toLowerCase() === email.toLowerCase());
						allocationTasks.push({
							email,
							displayName: member?.displayName || email,
							percent: field.value,
						});
					}
				}
			}

			// Run allocation creates and proposal deletion in parallel
			const actor = { email: user.get('email'), displayName: user.get('displayName') }
			const allocationPromises = allocationTasks.map(task =>
				siteApi.list(LIST_ALLOCATIONS).createItem(
					buildAllocationPayload({
						projectUUID: uuid,
						person: { email: task.email, displayName: task.displayName },
						period: { percent: task.percent },
						actor,
					})
				)
			);

			if (allocationPromises.length > 0 || prefillProposal) {
				const settledResults = await Promise.allSettled([
					...allocationPromises,
					...(prefillProposal ? [attemptProposalDeletion()] : []),
				]);

				// Handle allocation failures (first N results)
				settledResults.slice(0, allocationTasks.length).forEach((result, i) => {
					if (result.status === 'rejected') {
						console.error('[projects/new] allocation createItem failed', { task: allocationTasks[i], err: result.reason });
						Toast.warning(`Could not save allocation for ${allocationTasks[i].displayName || allocationTasks[i].email}`);
					}
				});

				// Handle proposal deletion result (last entry when applicable)
				if (prefillProposal) {
					const deleteResult = settledResults[allocationTasks.length];
					if (deleteResult && deleteResult.status === 'rejected') {
						console.error('[projects/new] proposal deletion failed after project create', { proposalUuid: prefillProposal.UUID, err: deleteResult.reason });
						Toast.warning('Project created, but the proposal could not be removed and should be deleted manually.');
					}
				}
			}

			// Delete draft after all other side-effects (non-blocking)
			if (activeDraftId) await attemptDraftDeletion(activeDraftId);

			loader.toggleLoader();
			Toast.success('Project created');
			Router.navigateTo('/');
		} catch (err) {
			console.error('[projects/new] submit error:', err);
			loader.toggleLoader();
			Toast.error(err?.message || 'Failed to create project');
		} finally {
			if (nextBtn.isAlive) nextBtn.isLoading = false;
		}
	}

	// -------------------------------------------------------------------------
	// Render — page wrapper
	// -------------------------------------------------------------------------

	const wizardPage = new Container([
		step2HeaderContainer,
		wizardTarget,
		wizard,
		step1Footer,
		step2Footer,
	], { class: 'app-wizard-page' });

	return [loader, wizardPage];
});
