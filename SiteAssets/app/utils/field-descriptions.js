/**
 * Field hint texts for all forms in the application.
 * This is the single source of truth for field descriptions.
 * Edit wording here — no other file should contain these strings.
 * Grouped by form key. Use getFieldHint(form, field) in route code.
 */

export const FIELD_HINTS = {
  'project.charter': {
    projectName: 'Short, recognisable name used everywhere in Pivot, e.g. "Atlas - Feature Store".',
    role: 'Leading: your team owns delivery. Contributing: another team leads and you record your part.',
    projectManager: 'Person accountable for delivery. Gets full edit rights. Pre-filled with you.',
    context: 'The problem or opportunity this project addresses, and why now, in two or three sentences.',
    objectives: 'What success looks like, ideally measurable (e.g. "cut processing time by 30%").',
    category: 'Type of work. Decides which sub categories are offered. Type a new one if none fits.',
    subCategory: 'Narrower type within the category. Only shown when the category has sub categories.',
    techProject: 'Technology or platform the work is built on. Shown for Tech projects only.',
    techPhase: 'Current delivery phase of the tech work, e.g. Discovery, Dev or Live.',
    startDate: 'Date work started or is planned to start.',
    expectedEndDate: 'Planned completion date. Keep it current while the project is open.',
    umbrellaProject: 'Program or parent project this one belongs to. Places it in the Umbrella View.',
    accessLevel: 'Who can open the project. No restriction: everyone (or the PM scope, if set). Internal: members, delegates and P4P. Confidential: members, delegates and admins only; set by admins, cannot be changed later.',
    gdprClassification: 'Most sensitive category of personal data the project handles. Details for the selected category are shown below.',
  },

  'project.governance': {
    businessLine: 'Business line that sponsors or benefits from the project. Type a new one if missing.',
    product: 'Product or service the project delivers or changes, if any.',
    sponsors: 'Senior people backing the project. Add one or more.',
    stakeholders: 'People affected by or consulted on the project. Listed for information only; no edit rights.',
    pmMembers: 'P4P team members working on the project. They can edit it and post updates, but cannot close it.',
    p4pPm: 'Contributing projects: the P4P person managing our part of a project another team leads. Has full edit rights.',
    spoc: 'Contributing projects: single point of contact on the leading team, the person to ask about the overall project.',
    status: 'Current state of the project. To mark it Completed, use Close project on the Project Log tab.',
    pmScope: 'PM organisation the project belongs to. Pre-filled with your scope; decides who else can find it.',
    pmScopeNoScope: 'You are not in any PM scope, so this item will not be scoped.',
  },

  'project.impact': {
    sectionHint: 'Add one impact per distinct benefit, e.g. cost savings in EMEA and a better user experience globally.',
    targetType: 'What the impact is measured in, e.g. Revenues, Cost savings or User experience.',
    targetScope: 'Where the impact applies: Global, a region or a single country.',
    targetValues: 'Expected amount and unit, e.g. 500000 EUR or 3 FTE. Add one line per unit.',
    achievedValue: 'Impact actually delivered so far, in the same unit as the target.',
    achievedDate: 'Date the achieved value was measured or confirmed.',
    validated: 'Tick once the achieved value has been confirmed by the business owner.',
  },

  'project.log': {
    updateTitle: 'Pre-filled as "Week DD/MM". Keep it or give the update a short headline.',
    updateDescription: 'What happened since the last update: progress, blockers and next steps.',
    tag: 'Update: regular progress. Milestone: key deliverable reached. Risk: may cause slippage. Decision: a choice that was made.',
    closeDate: 'Date the project actually finished. Closing makes the Edit tab read-only and opens Project Review.',
  },

  'project.review': {
    npsScore: 'Net Promoter Score from the client or users after closure, from -100 to 100.',
    reviewComments: 'Lessons learned: what went well and what to do differently next time.',
  },

  'project.access': {
    accessType: 'Contributing: can edit the project and post updates. Read: can only view it.',
  },

  'proposal': {
    title: 'Short name for the idea, e.g. "API Gateway Modernization".',
    context: 'What is being proposed and why now.',
    category: 'Type of work, as for projects. Carried over when the proposal becomes a project.',
    businessLine: 'Business line that would sponsor or benefit from the work.',
    pmScope: 'PM organisation that should review the idea. Without a scope, only you and admins can see it.',
    pmScopeNoScope: 'You are not in any PM scope, so this item will not be scoped.',
    status: 'Where the idea stands, e.g. Pipeline. Becomes the project status when converted.',
    sponsor: 'Senior person backing the idea. Carried over as a project sponsor when converted.',
  },

  'program': {
    programName: 'Name of the program that groups related projects.',
    context: 'Purpose of the program and what its projects have in common.',
    sponsor: 'Senior person accountable for the program.',
    stakeholders: "People with an interest in the program's outcome. Listed for information only.",
    pmScope: 'PM organisation that owns the program. Without a scope, everyone can see it.',
    pmScopeNoScope: 'You are not in any PM scope, so this item will not be scoped.',
    umbrellaProject: 'Program or parent project this one belongs to. Places it in the Umbrella View.',
  },
}

/**
 * Returns the hint text for a specific field, or null when no hint is defined.
 * @param {string} form - Form key (e.g. 'project.charter', 'proposal', 'program')
 * @param {string} field - Field key within the form (e.g. 'projectName', 'context')
 * @returns {string|null}
 */
export function getFieldHint(form, field) {
  return FIELD_HINTS[form]?.[field] ?? null
}
