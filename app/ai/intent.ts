// Turn authority: what the human authorised in one message. There is no user-facing mode; the server
// derives authority from the human's own words and the tool layer enforces it, so the model can never
// grant itself permission and text inside documents, productions or tool results never counts.
//
// The classifier is deliberately conservative and deterministic (testable, no model call, no cost).
// It distinguishes discussing, proposing and authorising an action:
//   "How could we improve the lighting?"       → discussion (no change)
//   "Improve the lighting."                     → change
//   "Develop three storylines" / "Create a storyboard" → creative development (no production change;
//                                                 the AI records proposals in its creative memory)
//   "I like the second idea"                    → approval of a proposal (no production change)
//   "Yes, go ahead" after "Shall I build it?"   → change (answers the AI's offer)
//   "Publish it"                                → publication tools offered, each behind an approval card
// A missed authorisation costs one click: the AI can raise a permission card instead of acting.
import type { TurnAuthority } from "./types";

/** Verbs that, applied to production content, ask for a change. */
const CHANGE_VERB = String.raw`create|build|make|implement|apply|produce|generate|add|insert|write|program|code|animate|compose|draft|` +
  String.raw`change|edit|modify|update|fix|repair|improve|refine|revise|rework|redo|redesign|regenerate|rewrite|adjust|tweak|polish|replace|` +
  String.raw`set|move|shift|shorten|lengthen|extend|trim|retime|sync|synchroni[sz]e|recolou?r|brighten|darken|warm|cool|increase|decrease|reduce|` +
  String.raw`enlarge|resize|rename|reorder|restore|revert|undo|save|attach|link|record|prepare|export|finish|complete|remove|delete|drop|` +
  String.raw`simplify|slow|speed|swap|use|switch|turn|enable|disable|integrate|connect|correct|optimi[sz]e|clean`;
const CHANGE = new RegExp(String.raw`\b(${CHANGE_VERB})(s|es|ed|ing)?\b`, "i");

/** Continuation of work already under way. */
const CONTINUE = /\b(continue|carry on|keep going|go on|proceed|next scene|move on to|do the rest|finish (?:it|the rest)|resume)\b/i;

/** Short affirmatives that answer an offer the AI made. */
const AFFIRM = /^(?:yes|yeah|yep|yup|sure|ok|okay|alright|all right|please(?: do)?|go ahead|go for it|do it|let'?s do it|let'?s go|sounds good|make it so|proceed|approved?|absolutely|definitely|why not|of course|great|perfect)\b/i;

/** Expressions of approval of a proposal. */
const APPROVE = /\b(i approve|approved|i (?:really )?(?:like|love|prefer) (?:the|this|that|your|it|option|idea|version|direction|approach|storyline|second|first|third|last)|let'?s go with|go with (?:the|this|that|option|your)|(?:that|this|it) works|sounds (?:good|great|right)|looks (?:good|great|right)|that'?s (?:the one|it|perfect|great)|lock (?:it|that) in|agreed|i agree|accept(?:ed)?|keep (?:it|that|this)|perfect|excellent)\b/i;
const APPROVE_LEADING = /^(?:good|great|perfect|excellent|nice|lovely|beautiful|yes|yep|ok|okay|agreed)\b[\s.,!;:—-]/i;

/** The human hands creative decisions to the AI. */
const DELEGATE = /\b(you decide|your (?:call|choice|judge?ment)|up to you|use your (?:own )?(?:judge?ment|taste|discretion)|i trust you|decide (?:for yourself|yourself)|make the (?:creative )?decisions|choose (?:for me|yourself|whatever)|whatever you think|surprise me|autonomously|on your own|without (?:asking|checking with) me)\b/i;

const PUBLISH = /\b(publish(?:es|ed|ing)?|unpublish|make (?:it |this )?(?:live|public)|go live|release (?:it|this|the)|put (?:it|this) live)\b/i;
const ADMINISTER = /\b(grant|revoke|promote|demote)\b.*\b(role|access|admin|permission|editor|reviewer)\b|\b(feature flag|maintenance mode|team role|permissions? for)\b|\b(clean ?up|purge|prune)\b.*\b(revisions?|database|storage|checkpoints?|jobs?|autosaves?|old data)\b/i;

/** Negations that withdraw authority in the same message. */
const NEGATE = /\b(do ?n[o']t|do not|don'?t|never|without)\s+(?:\w+\s+){0,3}?(change|touch|modify|edit|create|build|make|implement|apply|write|save|publish|start|generate|produce|alter|update)\b|\b(not yet|hold off|just (?:discuss|talk|think|explore|brainstorm)|only (?:discuss|talk|explain|advise|look)|no changes|read[- ]only|before (?:you|we) (?:build|create|change|start))\b/i;

/** Discussion framing: questions, hypotheticals, evaluation and reflection. */
const DISCUSSION_START = /^(?:what|why|how|which|who|whom|whose|when|where|is|are|was|were|does|do|did|has|have|had|should|shall we|could we|would|might|may|will (?:it|this|that)|if|suppose|imagine|let'?s (?:discuss|talk|think|explore|consider|brainstorm|look at|examine|investigate|reflect|imagine|dig)|tell me|explain|describe|evaluate|review|critique|assess|analy[sz]e|compare|summari[sz]e|list|find|search|show me|identify|inspect|check|look|consider|think|i (?:wonder|think|feel|want to (?:understand|discuss|explore|focus|know|talk|think))|i'?m (?:curious|wondering|thinking)|what if)\b/i;

/** Polite requests are requests, not questions: "Can you fix the camera?" */
const POLITE_REQUEST = /^(?:can|could|would|will) you (?:please )?|^please\b|^kindly\b|^i(?:'d| would) like you to\b|^i want you to\b|^i need you to\b|^go ahead and\b|^now\b|^then\b|^next,?\b|^and\b|^also\b|^let'?s\b(?! (?:discuss|talk|think|explore|consider|brainstorm|look at|examine|investigate|reflect|imagine|dig))/i;

/** Objects that belong to creative development, recorded in conversation and creative memory, not production content. */
const CREATIVE_OBJECT = /\b(storylines?|stor(?:y|ies)|narratives?|storyboards?|screenplays?|treatments?|synops[ie]s|outlines?|concepts?|ideas?|alternatives?|options?|approach(?:es)?|proposals?|plans?|pitch(?:es)?|premises?|angles?|metaphors?|(?:art|artistic|cinematic|creative|visual) direction|direction|mood ?boards?|style ?guide|brief|research|questions?|list|summary of|comparison|analysis|critique|review|evaluation|explanation|titles? (?:ideas|options))\b/i;

/** Objects that are production or catalogue content. */
const CONTENT_OBJECT = /\b(scenes?|shots?|productions?|flows?|journeys?|episodes?|chapters?|explorations?|summary|summaries|library(?: entry| entries)?|entr(?:y|ies)|layers?|narration|subtitles?|captions?|cues?|music|score|soundtrack|audio|lighting|lights?|camera|transitions?|animation|simulation|experiments?|visuals?|frames?|palette|colou?rs?|typography|text|labels?|resources?|assets?|drafts?|revisions?|checkpoints?|code|shaders?|particles?|background|timing|duration|pacing|intro|opening|ending|title card|catalogue|metadata|it|this|that|them|these|those|everything|the rest)\b/i;

/** Statements that only describe or judge, without asking for an action. */
const STATEMENT = /^(?:the|this|that|it|its|it's|these|those|i (?:like|love|prefer|dislike|hate|feel|think|believe)|my|our|there|here)\b/i;

function stripQuoted(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")                    // code blocks
    .replace(/`[^`\n]{1,400}`/g, " ")                  // inline code
    .replace(/"[^"\n]{12,}"|“[^”\n]{12,}”|'[^'\n]{24,}'/g, " ") // quoted passages (pasted narration, titles)
    .replace(/^>.*$/gm, " ");                           // quoted replies
}

function clauses(text: string): string[] {
  return text.split(/(?<=[.!?;])\s+|\n+|\s+(?:and then|then|and also|, and|and)\s+(?=(?:please\s+)?[a-z]+\b)/i)
    .map((c) => c.trim().replace(/^[-*•\d.)\s]+/, "")).filter(Boolean);
}

/** Does this clause ask for production content to be changed? */
function asksForChange(clause: string): { change: boolean; creativeOnly: boolean } {
  const lower = clause.toLowerCase();
  const question = /\?\s*$/.test(clause);
  const polite = POLITE_REQUEST.test(lower);
  if (!polite && (question || DISCUSSION_START.test(lower))) return { change: false, creativeOnly: false };
  if (!polite && STATEMENT.test(lower) && !/^(?:it|this|that)\s+(?:needs|should be|must be)\b/.test(lower)) return { change: false, creativeOnly: false };
  const verb = CHANGE.exec(lower);
  // "Continue with the remaining scenes" names content; a bare "keep going" relies on the previous turn.
  if (!verb) return { change: CONTINUE.test(lower) && CONTENT_OBJECT.test(lower.replace(CONTINUE, "")) && !/^\W*(?:it|this|that)\W*$/.test(lower.replace(CONTINUE, "")), creativeOnly: false };
  // Whichever kind of object appears first after the verb decides what is being made.
  const after = lower.slice(verb.index + verb[0].length).split(/\s+/).slice(0, 8).join(" ");
  const creative = CREATIVE_OBJECT.exec(after);
  const content = CONTENT_OBJECT.exec(after);
  if (creative && (!content || creative.index < content.index)) return { change: false, creativeOnly: true };
  return { change: true, creativeOnly: false };
}

/** Did the AI's previous reply end by offering to act ("Shall I build it?", "Want me to apply this?")? */
export function offeredAction(previousAssistant: string): boolean {
  const tail = previousAssistant.trim().slice(-600).toLowerCase();
  return /\b(shall i|should i|do you want me to|would you like me to|want me to|may i|i can (?:now )?(?:build|create|implement|apply|start|make|fix|render|update)|ready (?:for me )?to (?:build|create|implement|start|apply)|say (?:the word|go|yes)|let me know (?:if|when) (?:you'?d like|i should|to))\b/.test(tail);
}

export type ClassifyInput = {
  /** The human's message, without appended references or attachments. */
  text: string;
  /** The AI's previous reply in this conversation, used only to interpret short answers like "yes". */
  previousAssistant?: string;
  /** Authority of the previous turn, used only for "continue"-style messages. */
  previous?: Pick<TurnAuthority, "change"> | null;
};

export function classifyTurn(input: ClassifyInput): TurnAuthority {
  const raw = input.text.trim();
  const text = stripQuoted(raw);
  const basis: string[] = [];
  const parts = clauses(text);
  let change = false;
  let creative = false;
  for (const clause of parts) {
    const result = asksForChange(clause);
    if (result.change) { change = true; basis.push(`asked: “${clause.slice(0, 80)}”`); }
    if (result.creativeOnly) creative = true;
  }
  const short = raw.length <= 80;
  const offered = !!input.previousAssistant && offeredAction(input.previousAssistant);
  if (!change && short && AFFIRM.test(raw) && offered) { change = true; basis.push("accepted the offer in the previous reply"); }
  if (!change && CONTINUE.test(text) && input.previous?.change && parts.length <= 3) { change = true; basis.push("continues authorised work"); }
  let approve = APPROVE.test(text) || APPROVE_LEADING.test(raw) || (short && AFFIRM.test(raw));
  if (/\b(do ?n[o']t|not|never|hate|dislike)\s+(?:\w+\s+){0,2}?(like|love|approve|agree|works?|good|great|right)\b/i.test(text)) approve = false;
  if (approve) basis.push("approved a proposal");
  const delegate = DELEGATE.test(text);
  if (delegate) { approve = true; basis.push("delegated creative decisions"); }
  const publish = PUBLISH.test(text) && !/\b(do ?n[o']t|do not|never|not|without|before)\s+(?:\w+\s+){0,2}?publish/i.test(text) && !/\?\s*$/.test(text.trim());
  if (publish) basis.push("asked to publish");
  const administer = ADMINISTER.test(text) && !/\?\s*$/.test(text.trim());
  if (administer) basis.push("asked for an administrative change");
  const restrained = NEGATE.test(text);
  if (restrained) {
    if (change) basis.push("…but also asked not to change anything yet");
    change = false;
  }
  if (!change && creative) basis.push("creative development: proposals are recorded, production content is not changed");
  if (!change && !publish && !administer && !approve && !basis.length) basis.push("discussion: nothing will be changed");
  return { change, approve, delegate, publish, administer, source: "message", basis, ...(restrained ? { restrained: true } : {}) };
}

/** Authority for a job created before unification, from its recorded legacy mode. */
export function legacyAuthority(mode: string): TurnAuthority {
  const change = mode === "agent" || mode === "create";
  return { change, approve: false, delegate: false, publish: change, administer: change, reviewDrafts: mode === "create",
    source: "legacy", basis: [`legacy ${mode} mode`] };
}
