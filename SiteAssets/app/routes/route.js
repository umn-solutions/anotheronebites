import {
	defineRoute,
	Text,
	Container,
	Button,
	FormField,
	TextInput,
	ComboBox,
	Toast,
	CurrentUser,
	__lodash,
} from "../libs/nofbiz/nofbiz.base.js";
import {
	LIST_PROJECTS,
	LIST_PROGRAMS,
	LIST_PROPOSALS,
	ITEM_TYPES,
	APP_NAME,
} from "../utils/constants.js";
import { loadScopes, getScopeOptions } from "../utils/scopes.js";
import { loadDefinitions } from "../utils/definitions.js";
import {
	createProjectCard,
	createProgramCard,
	createProposalCard,
} from "../utils/project-card.js";
import { buildSearchQuery, applyFilters } from "../utils/search.js";
import { comboValue } from "../utils/form-helpers.js";
import { getAppSiteApi } from "../utils/app-state.js";
import {
	filterVisibleItems,
	fetchAllDelegations,
	fetchUserScopes,
} from "../utils/access-control.js";

export default defineRoute(async (config) => {
	config.setRouteTitle(APP_NAME);

	const user = new CurrentUser();
	const siteApi = getAppSiteApi();
	const canAccessAdmin = user.accessLevel === 'ADMIN';

	// Fetch scope options (PM scope filter) and definition options (Status,
	// ProjectType filters) in parallel. Each load handles its own error so a
	// failure in one never blanks the other or leaves a ComboBox with undefined.
	const [pmScopeOptions, projectTypeOptions, projectStatusOptions] =
		await Promise.all([
			loadScopes(siteApi)
				.then(getScopeOptions)
				.catch((err) => {
					console.error("[Home] Failed to load scopes:", err);
					return [];
				}),
			loadDefinitions(siteApi)
				.then((defs) => ({
					types: defs.get("ProjectTypes"),
					statuses: defs.get("ProjectStatuses"),
				}))
				.catch((err) => {
					console.error("[Home] Failed to load definitions:", err);
					return { types: [], statuses: [] };
				}),
		]).then(([scopes, defs]) => [scopes, defs.types, defs.statuses]);

	// ------------------------------------------------------------------
	// State
	// ------------------------------------------------------------------

	// Search query FormField -- drives the server fetch and clear-button toggle
	const queryField = new FormField({ value: "" });

	// Filter FormFields -- value changes trigger client-side re-filter
	const itemTypeFilter = new FormField({ value: "" });
	const statusFilter = new FormField({ value: "" });
	const typeFilter = new FormField({ value: "" });
	const pmScopeFilter = new FormField({ value: "" });

	// Backing data (set after each server search)
	let currentResults = [];
	let searchToken = 0; // guards against stale in-flight responses overwriting newer ones

	// ------------------------------------------------------------------
	// Lodash debounce for the server fetch (300ms). The FormField itself is
	// updated on every keystroke (debounceMs: 0 on TextInput) so the
	// clear-button toggle fires immediately, while the API call is throttled.
	// ------------------------------------------------------------------

	const debouncedSearch = __lodash.debounce((text) => performSearch(text), 300);

	// ------------------------------------------------------------------
	// Stage ref (set once the tree is built; used for alive checks)
	// ------------------------------------------------------------------

	/** @type {Container|null} */
	let stage = null;

	// ------------------------------------------------------------------
	// Result count text node (updated via .children setter)
	// ------------------------------------------------------------------

	const resultCountText = new Text("", {
		type: "span",
		class: "app-home-bar__count-text",
	});

	const resultCountNode = new Container([resultCountText], {
		class: "app-home-bar__count",
	});

	function updateResultCount(filtered) {
		const q = queryField.value;
		const n = filtered.length;
		if (q.trim().length > 0) {
			resultCountText.children = [
				`${n} ${n === 1 ? "result" : "results"} for "${q}"`,
			];
		} else {
			resultCountText.children = [`${n} ${n === 1 ? "result" : "results"}`];
		}
	}

	// ------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------

	function buildCards(items) {
		return items.map((item) => {
			if (item._type === "program") return createProgramCard(item);
			if (item._type === "proposal") return createProposalCard(item);
			return createProjectCard(item);
		});
	}

	// ------------------------------------------------------------------
	// Render results + empty state
	// ------------------------------------------------------------------

	function renderResults() {
		if (!stage?.isAlive) return;

		const filtered = applyFilters(currentResults, {
			itemType: comboValue(itemTypeFilter.value),
			status: comboValue(statusFilter.value),
			projectType: comboValue(typeFilter.value),
			pmScope: comboValue(pmScopeFilter.value),
		});

		const isEmpty = filtered.length === 0;

		if (resultsGridContainer?.isAlive) {
			resultsGridContainer.children = isEmpty ? [] : buildCards(filtered);
		}

		if (emptyStateContainer?.isAlive) {
			if (isEmpty) {
				emptyStateContainer.instance?.addClass("is-shown");
			} else {
				emptyStateContainer.instance?.removeClass("is-shown");
			}
		}

		updateResultCount(filtered);
	}

	// ------------------------------------------------------------------
	// Search (server-side query + access filtering)
	// ------------------------------------------------------------------

	async function performSearch(text) {
		const myToken = ++searchToken;
		const isShowAll = !text.trim();

		const loading = Toast.loading(isShowAll ? "Loading…" : "Searching…");
		try {
			const [projects, programs, proposals, delegations, userScopes] =
				await Promise.all([
					siteApi
						.list(LIST_PROJECTS)
						.getItems(buildSearchQuery(text, "project")),
					siteApi
						.list(LIST_PROGRAMS)
						.getItems(buildSearchQuery(text, "program")),
					siteApi
						.list(LIST_PROPOSALS)
						.getItems(buildSearchQuery(text, "proposal")),
					fetchAllDelegations(siteApi),
					fetchUserScopes(siteApi, user.get("email")),
				]);

			if (myToken !== searchToken) {
				loading.dismiss();
				return;
			}

			const { projects: filteredProjects, programs: filteredPrograms, proposals: filteredProposals } =
				filterVisibleItems({
					projects,
					programs,
					proposals,
					userEmail: user.get("email"),
					siteAccessLevel: user.accessLevel,
					delegations,
					userScopes,
				});

			currentResults = [
				...filteredProjects.map((p) => ({ ...p, _type: "project" })),
				...filteredPrograms.map((p) => ({ ...p, _type: "program" })),
				...filteredProposals.map((p) => ({ ...p, _type: "proposal" })),
			];

			loading.dismiss();
			renderResults();
		} catch (err) {
			console.error("[Home] Search failed:", err);
			loading.error(isShowAll ? "Failed to load. Please try again." : "Search failed. Please try again.");
			currentResults = [];
			renderResults();
		}
	}

	// ------------------------------------------------------------------
	// Clear search -- resets the FormField which triggers the subscriber
	// which cancels any in-flight debounce and fires performSearch("")
	// ------------------------------------------------------------------

	function clearSearch() {
		queryField.value = "";
	}

	// ------------------------------------------------------------------
	// QueryField subscriber:
	// - Toggles has-value class on searchFieldComp for the clear button
	// - Fires debouncedSearch for the actual API call
	// This is the ONLY place where the has-value class is managed.
	// ------------------------------------------------------------------

	queryField.subscribe((text) => {
		if (searchFieldComp?.isAlive) {
			if (text.trim().length > 0) {
				searchFieldComp.instance?.addClass("has-value");
			} else {
				searchFieldComp.instance?.removeClass("has-value");
			}
		}

		if (text.trim().length > 0) {
			debouncedSearch(text);
			return;
		}

		// Empty box -- show the full portfolio
		debouncedSearch.cancel();
		performSearch("");
	});

	// ------------------------------------------------------------------
	// "/" key shortcut (focus field; only when not inside an editable)
	// Self-cleaning via AbortController.
	// ------------------------------------------------------------------

	const keyAbort = new AbortController();

	document.addEventListener(
		"keydown",
		(e) => {
			if (!stage?.isAlive) {
				keyAbort.abort();
				return;
			}
			if (
				e.key === "/" &&
				document.activeElement?.tagName !== "INPUT" &&
				document.activeElement?.tagName !== "TEXTAREA" &&
				document.activeElement?.tagName !== "SELECT"
			) {
				e.preventDefault();
				focusSearch();
			}
		},
		{ signal: keyAbort.signal },
	);

	// ------------------------------------------------------------------
	// Component tree
	// ------------------------------------------------------------------

	// --- Search field (embedded in the top bar) ---
	// TextInput bound to queryField with debounceMs:0 so the FormField is
	// updated on every keystroke, firing the subscriber immediately.
	// The actual server call is debounced separately inside the subscriber.

	const queryTextInput = new TextInput(queryField, {
		placeholder: "Search projects…",
		debounceMs: 0,
		autocomplete: false,
		spellcheck: false,
	});

	// Focus escape hatch: focusOnInput() lives on FormField (and is a no-op
	// without a validator), not on TextInput, so focus the <input> directly.
	const focusSearch = () => queryTextInput.instance?.trigger("focus");

	// "x" clear affordance (visible via has-value class on the field wrapper)
	const clearBtn = new Button("x", {
		class: "app-home-clear",
		onClickHandler: clearSearch,
	});

	const searchFieldComp = new Container(
		[
			new Container([], { class: "app-home-icon" }),
			queryTextInput,
			clearBtn,
		],
		{
			class: "app-home-field",
			onClickHandler: focusSearch,
		},
	);

	// --- Top bar: search field + filter dropdowns + result count ---

	const itemTypeCombo = new ComboBox(itemTypeFilter, ITEM_TYPES, {
		allowFiltering: false,
		placeholder: "Type",
	});

	const statusCombo = new ComboBox(statusFilter, projectStatusOptions, {
		allowFiltering: false,
		placeholder: "Status",
	});

	const projTypeCombo = new ComboBox(typeFilter, projectTypeOptions, {
		allowFiltering: false,
		placeholder: "Category",
	});

	const pmScopeCombo = canAccessAdmin
		? new ComboBox(pmScopeFilter, pmScopeOptions, {
				allowFiltering: false,
				placeholder: "PM scope",
			})
		: null;

	const filterBar = new Container(
		[
			searchFieldComp,
			itemTypeCombo,
			statusCombo,
			projTypeCombo,
			...(canAccessAdmin ? [pmScopeCombo] : []),
			resultCountNode,
		],
		{ class: "app-home-bar" },
	);

	// --- Results grid ---

	const resultsGrid = new Container([], { class: "app-home-grid" });

	// --- Empty state ---

	const emptyState = new Container(
		[
			new Container(
				[
					new Container([], {
						class: "app-home-empty__sq app-home-empty__sq--sm",
					}),
					new Container([], {
						class: "app-home-empty__sq app-home-empty__sq--md",
					}),
					new Container([], {
						class: "app-home-empty__sq app-home-empty__sq--lg",
					}),
				],
				{ class: "app-home-empty__squares" },
			),
			new Text("Nothing matches your search", {
				type: "h2",
				class: "app-home-empty__heading",
			}),
			new Text(
				"Try a shorter search term, or clear the filters.",
				{ type: "p", class: "app-home-empty__desc" },
			),
			new Button("Clear search", {
				class: "app-btn-wash",
				onClickHandler: clearSearch,
			}),
		],
		{ class: "app-home-empty" },
	);

	// --- Results area ---

	const resultsArea = new Container([resultsGrid, emptyState], {
		class: "app-home-results",
	});

	// Assign module-level refs now that the component instances exist
	const resultsGridContainer = resultsGrid;
	const emptyStateContainer = emptyState;

	// --- Stage (outermost; flex column containing bar + results) ---

	const stageComp = new Container(
		[filterBar, resultsArea],
		{ class: "app-home-stage" },
	);

	// Assign stage ref so renderResults and the keydown listener can check isAlive
	stage = stageComp;

	// ------------------------------------------------------------------
	// FormField subscriptions (client-side re-filter on ComboBox change)
	// ------------------------------------------------------------------

	itemTypeFilter.subscribe(renderResults);
	statusFilter.subscribe(renderResults);
	typeFilter.subscribe(renderResults);
	if (canAccessAdmin) pmScopeFilter.subscribe(renderResults);

	// ------------------------------------------------------------------
	// Initial show-all load.
	// No setTimeout needed: the stage being in the DOM is not a prerequisite
	// for the async performSearch call -- renderResults checks isAlive before
	// any DOM operation and the first DOM write happens after the await resolves.
	// ------------------------------------------------------------------

	performSearch("");

	return [stageComp];
});
