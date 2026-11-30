import {
	Card,
	Text,
	Container,
	Router,
} from "../libs/nofbiz/nofbiz.base.js";
import { accessLevelLabel, initials } from "./display-helpers.js";

export function statusClass(status) {
	const key = (status || "").toLowerCase().replace(/\s+/g, "-");
	return `app-status-badge app-status--${key}`;
}

/**
 * Shared card shell used by all three factories.
 *
 * Layout:
 *   Row 1  - kind marker + kind word ("Project"), optional "in <umbrella>", status badge on the right
 *   Row 2  - title (2-line clamp)
 *   Row 3  - context (2-line clamp)
 *   Footer - hairline, then owner (neutral initials + name) left and plain-text facts right
 *            (category, scope, access level; Confidential is tinted)
 *
 * The kind colour (project green, program blue, proposal grey) lives on the
 * card modifier class as --app-result-kind and paints the small square
 * before the kind word, so the colour always sits next to its label.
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
	const lineage = new Container(
		[
			new Text(kind, { type: "span", class: "app-result-card__kind" }),
			umbrella
				? new Text(`in ${umbrella}`, { type: "span", class: "app-result-card__umbrella" })
				: null,
		].filter(Boolean),
		{ class: "app-result-card__lineage" },
	);

	const headerRow = new Container(
		[
			lineage,
			status
				? new Text(status, { type: "span", class: statusClass(status) })
				: null,
		].filter(Boolean),
		{ class: "app-result-card__header" },
	);

	const titleText = new Text(title, { type: "h3", class: "app-result-card__title" });

	const descRow = new Text(description || "", {
		type: "p",
		class: "app-result-card__desc",
	});

	const owner = new Container(
		pm
			? [
				new Text(initials(pm), { type: "span", class: "app-cap-avatar app-result-card__avatar" }),
				new Text(pm, { type: "span", class: "app-result-card__owner-name" }),
			]
			: [],
		{ class: "app-result-card__owner" },
	);

	const facts = [type, pmScope]
		.filter(Boolean)
		.map((value) => new Text(value, { type: "span", class: "app-result-card__fact" }));
	if (accessLevel) {
		const modifier = accessLevel === "Confidential" ? " app-result-card__fact--confidential" : "";
		facts.push(new Text(accessLevelLabel(accessLevel), { type: "span", class: `app-result-card__fact${modifier}` }));
	}

	const footerRow = new Container(
		[owner, new Container(facts, { class: "app-result-card__facts" })],
		{ class: "app-result-card__footer" },
	);

	const card = new Card(
		[headerRow, titleText, descRow, footerRow],
		{ class: `app-result-card ${kindClass}` },
	);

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
			status: "In Progress",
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
