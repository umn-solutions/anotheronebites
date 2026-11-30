import {
	Card,
	Text,
	Container,
	Router,
} from "../libs/nofbiz/nofbiz.base.js";
import { accessLevelLabel } from "./display-helpers.js";

export function statusClass(status) {
	const key = (status || "").toLowerCase().replace(/\s+/g, "-");
	return `app-status-badge app-status--${key}`;
}

/**
 * Shared card shell used by all three factories.
 *
 * Layout:
 *   Band   - tinted strip across the top in the kind colour (project green,
 *            program blue, proposal grey): kind word + optional "in <umbrella>"
 *   Head   - title (2-line clamp) + status badge on the right (when the item has a status)
 *   Body   - context (2-line clamp)
 *   Footer - owner name left, plain-text facts right (category, scope,
 *            access level; Confidential is tinted)
 *
 * The kind colours live on the card modifier class (--app-result-kind-bg /
 * --app-result-kind-fg), so the band and its label always agree.
 *
 * @param {object} opts
 * @param {string}   opts.title
 * @param {string}   [opts.status]
 * @param {string}   [opts.pm]          PM or sponsor display name
 * @param {string}   [opts.description] Context text
 * @param {string}   [opts.type]        ProjectType / BusinessLine
 * @param {string}   opts.kind          "Project" / "Program" / "Proposal"
 * @param {string}   [opts.umbrella]    Umbrella program/project name
 * @param {string}   [opts.pmScope]     PM scope name
 * @param {string}   [opts.accessLevel] Project access level (projects only)
 * @param {string}   kindClass          Card modifier (e.g. "app-result-card--project")
 * @param {Function} onClick
 */
function createResultCard({ title, status, pm, description, type, kind, umbrella, pmScope, accessLevel }, kindClass, onClick) {
	const band = new Container(
		[
			new Text(kind, { type: "span", class: "app-result-card__kind" }),
			umbrella
				? new Text(`in ${umbrella}`, { type: "span", class: "app-result-card__umbrella" })
				: null,
		].filter(Boolean),
		{ class: "app-result-card__band" },
	);

	const head = new Container(
		[
			new Text(title, { type: "h3", class: "app-result-card__title" }),
			status
				? new Text(status, { type: "span", class: statusClass(status) })
				: null,
		].filter(Boolean),
		{ class: "app-result-card__head" },
	);

	const descRow = new Text(description || "", {
		type: "p",
		class: "app-result-card__desc",
	});

	const facts = [type, pmScope]
		.filter(Boolean)
		.map((value) => new Text(value, { type: "span", class: "app-result-card__fact" }));
	if (accessLevel) {
		const modifier = accessLevel === "Confidential" ? " app-result-card__fact--confidential" : "";
		facts.push(new Text(accessLevelLabel(accessLevel), { type: "span", class: `app-result-card__fact${modifier}` }));
	}

	const footerRow = new Container(
		[
			new Text(pm || "", { type: "span", class: "app-result-card__owner" }),
			new Container(facts, { class: "app-result-card__facts" }),
		],
		{ class: "app-result-card__footer" },
	);

	const body = new Container([head, descRow, footerRow], { class: "app-result-card__body" });

	const card = new Card([band, body], { class: `app-result-card ${kindClass}` });

	card.setEventHandler("click", onClick);

	return card;
}

/**
 * Extract display name from a UserIdentity field value (already auto-parsed
 * by ListApi or still a raw JSON string).
 */
function extractDisplayName(field) {
	if (!field) return "";
	try {
		if (typeof field === "object") return field.displayName || field.name || "";
		if (typeof field === "string" && field.startsWith("{")) {
			const parsed = JSON.parse(field);
			return parsed.displayName || parsed.name || "";
		}
		return String(field);
	} catch (err) {
		console.warn("[project-card] failed to parse UserIdentity field, returning empty name", { field, err });
		return "";
	}
}

export function createProjectCard(project) {
	return createResultCard(
		{
			title: project.Title,
			status: project.Status,
			pm: extractDisplayName(project.ProjectManager),
			description: project.Context,
			type: project.ProjectType || "",
			kind: "Project",
			umbrella: project.UmbrellaProgram || "",
			pmScope: project.PMScope || "",
			// Always show access level on project cards; treat missing as NoRestriction
			accessLevel: project.AccessLevel || "NoRestriction",
		},
		"app-result-card--project",
		() => Router.navigateTo("projects/detail", { query: { uuid: project.UUID } }),
	);
}

export function createProgramCard(program) {
	return createResultCard(
		{
			title: program.Title,
			pm: extractDisplayName(program.ProgramSponsor),
			description: program.Context,
			type: "",
			kind: "Program",
			umbrella: program.UmbrellaProgram || "",
			pmScope: program.PMScope || "",
		},
		"app-result-card--program",
		() => Router.navigateTo("programs/detail", { query: { uuid: program.UUID } }),
	);
}

export function createProposalCard(proposal) {
	return createResultCard(
		{
			title: proposal.Title,
			status: proposal.Status,
			pm: extractDisplayName(proposal.Sponsor),
			description: proposal.Context,
			type: proposal.ProjectType || proposal.BusinessLine || "",
			kind: "Proposal",
			umbrella: "",
			pmScope: proposal.PMScope || "",
		},
		"app-result-card--proposal",
		() => Router.navigateTo("proposals/detail", { query: { uuid: proposal.UUID } }),
	);
}
