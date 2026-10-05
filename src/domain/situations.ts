import { behaviourForSkill, behaviourLabel } from "./behaviours";
import type {
  BehaviourKey,
  Challenge,
  ChallengeAttempt,
  Id,
  IsoInstant,
  Reflection,
  SocialGpsCheckin,
  TrainingContext,
  UserSkillState,
} from "./types";

// ---------------------------------------------------------------------------
// Situational transfer.
//
// Independence is the product's central claim, and until now it rested on two
// weak foundations: a closed transfer loop computed from transcripts Rapport
// scored itself, and real-world missions whose only record was "did you do it"
// and a 1-5 difficulty. Neither says anything about *where* a behaviour holds.
//
// This module is the cheap half of the answer: after a real mission in a named
// situation, three questions — did the moment come up, did they try it, did the
// conversation continue, how hard was it. That yields a situation-by-situation
// map, which is what makes "does this travel?" a question rather than a guess.
//
// Two constraints shape everything here.
//
// First, this is a self-report and the copy says so wherever the number
// appears. Nobody else was in the room; the person answering is the same person
// the app is trying to help, and their recollection is as fallible as anyone's.
// The honest name for this evidence is "observed transfer, self-reported".
//
// Second, absence is recorded rather than treated as failure. A check-in can
// answer "no-opportunity", because in any real week the situation sometimes
// never arises. Without that, a check-in could only ever say yes, and a measure
// that cannot say no is decoration, not measurement.
// ---------------------------------------------------------------------------

export interface Situation {
  id: string;
  label: string;
  description: string;
  skillId: Id;
  behaviour: BehaviourKey;
  mission: string;
  context: string;
  completionCriteria: string[];
  contexts: TrainingContext[];
}

export const SITUATIONS = [
  {
    id: "group-project",
    label: "Group project",
    description: "A meeting, seminar or shared task where you tend to wait for an opening.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "Contribute one clear point in the first ten minutes, before anyone asks you.",
    context: "A group project, seminar, or planning conversation.",
    completionCriteria: [
      "You spoke before being invited",
      "Your point was one clear sentence",
      "It connected to the work in front of you",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "party",
    label: "Party",
    description: "A social setting where the goal is to stay curious rather than perform.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "Ask one follow-up question about something they said before introducing your own experience.",
    context: "A party, dinner, or informal conversation with someone you do not know well.",
    completionCriteria: [
      "Your question used a detail they actually shared",
      "You asked before telling your own story",
      "You stayed with their answer for one more beat",
    ],
    contexts: ["social", "strangers"],
  },
  {
    id: "meeting-new",
    label: "Meeting someone new",
    description: "A first conversation where one good question beats a perfect introduction.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "Ask one follow-up question about something they said before introducing your own experience.",
    context: "A first conversation at work, class, an event, or through a mutual friend.",
    completionCriteria: [
      "You noticed one specific detail",
      "You asked about it before sharing your own experience",
      "You let their answer finish",
    ],
    contexts: ["social", "work", "study", "strangers"],
  },
  {
    id: "friend-disagreement",
    label: "Disagreement with a friend",
    description: "A moment where being understood matters more than winning the point.",
    skillId: "diff.conflict",
    behaviour: "conversationalRepair",
    mission: "Restate your friend's position in a way they could recognise, before giving your own view.",
    context: "A disagreement with someone you want to stay connected to.",
    completionCriteria: [
      "You named their position without arguing with it",
      "You checked that you had it right",
      "You gave your view only after the check",
    ],
    contexts: ["social", "family"],
  },
  {
    id: "presentation",
    label: "Presentation",
    description: "A presentation, demo or update where clarity beats extra context.",
    skillId: "lead.clarity",
    behaviour: "clarity",
    mission: "Open with your main point in the first sentence, then give one reason.",
    context: "A presentation, demo, stand-up, or spoken update.",
    completionCriteria: [
      "Your main point came first",
      "You gave one reason or implication",
      "You did not apologise before starting",
    ],
    contexts: ["work", "study"],
  },
  // --- The wider map of ordinary life ------------------------------------
  // A skill only counts once it travels. These situations are the rooms the
  // product can suggest testing a behaviour in: specific enough to picture,
  // ordinary enough to actually happen this week.
  {
    id: "classroom",
    label: "Classroom",
    description: "A class or seminar where you tend to listen rather than contribute.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "In one class or seminar, contribute one point before anyone asks for your view.",
    context: "A lesson, seminar or workshop where discussion happens.",
    completionCriteria: [
      "You spoke before being invited",
      "Your point connected to the work in front of you",
      "It was one sentence, not a speech",
    ],
    contexts: ["study"],
  },
  {
    id: "university",
    label: "Sixth form / university",
    description: "Course-mates and campus life, where conversations start from nothing.",
    skillId: "conv.start",
    behaviour: "questionQuality",
    mission: "In one conversation at sixth form or university, ask one open question about what they are studying or working on.",
    context: "Between classes, in a shared space, or on a course with people you barely know.",
    completionCriteria: [
      "The question could not be answered with yes or no",
      "You asked it out loud",
      "You stayed for their answer",
    ],
    contexts: ["study", "social"],
  },
  {
    id: "workplace",
    label: "Workplace",
    description: "Ordinary work conversations where you stay neutral when you have a view.",
    skillId: "conf.opinions",
    behaviour: "assertiveness",
    mission: "In one workplace conversation, state a preference or opinion once, with one reason, without hedging it.",
    context: "A chat with a colleague where a decision or preference comes up.",
    completionCriteria: [
      "You said what you actually think",
      "One reason, no run-up",
      "You did not immediately soften it",
    ],
    contexts: ["work"],
  },
  {
    id: "meeting",
    label: "Meeting",
    description: "A scheduled meeting where the first contribution is the expensive one.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "In one meeting, make one comment in the first ten minutes — agreement plus one sentence counts.",
    context: "A team meeting, stand-up, or group call.",
    completionCriteria: [
      "You spoke within the first ten minutes",
      "Unprompted — nobody asked you directly",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "sports-team",
    label: "Sports team",
    description: "Training, matches and the social side around them.",
    skillId: "grp.include",
    behaviour: "inclusion",
    mission: "In one session or social with your team, bring someone into the conversation by name with a specific question.",
    context: "Before, during or after training — wherever the group gathers.",
    completionCriteria: [
      "You used their name",
      "Your question was specific, not general",
      "You left space for their answer",
    ],
    contexts: ["social"],
  },
  {
    id: "family",
    label: "Family",
    description: "Family conversations where advice arrives before it is asked for.",
    skillId: "emp.validation",
    behaviour: "empathy",
    mission: "In one family conversation, name how the other person seems to feel before offering any view or advice.",
    context: "At home, on the phone, or in a family group chat.",
    completionCriteria: [
      "You named how it seemed for them",
      "No advice straight after",
    ],
    contexts: ["family"],
  },
  {
    id: "close-friends",
    label: "Close friends",
    description: "Conversations with people you know well, where depth is one question away.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "With a close friend, ask one follow-up question about something they mentioned before changing the subject.",
    context: "Any conversation with someone you know well.",
    completionCriteria: [
      "Your question used a detail they actually shared",
      "You asked before moving the conversation on",
    ],
    contexts: ["social", "family"],
  },
  {
    id: "new-people",
    label: "New people",
    description: "First conversations where questions without disclosure feel like an interview.",
    skillId: "conv.balance",
    behaviour: "reciprocity",
    mission: "In one conversation with someone new, offer something about yourself after they answer, before your next question.",
    context: "A first conversation at work, class, an event, or through a mutual friend.",
    completionCriteria: [
      "You offered something of your own between questions",
      "It was related to what they said",
    ],
    contexts: ["strangers", "social", "work", "study"],
  },
  {
    id: "club",
    label: "Club or society",
    description: "A club, class or society where conversations are already running when you arrive.",
    skillId: "grp.joining",
    behaviour: "floorEntry",
    mission: "At a club or society session, join one conversation already in progress — on their topic, not a new one.",
    context: "A club, society, regular class or hobby group.",
    completionCriteria: [
      "You listened first",
      "Your first contribution was on the topic in play",
      "No apology for joining",
    ],
    contexts: ["social", "strangers"],
  },
  {
    id: "disagreement",
    label: "Disagreement",
    description: "A live disagreement where being understood matters more than winning.",
    skillId: "asrt.disagree",
    behaviour: "assertiveness",
    mission: "In one disagreement, restate their position in a way they could recognise before giving your own view.",
    context: "Any disagreement where the relationship matters more than the point.",
    completionCriteria: [
      "You named their position without arguing with it",
      "You gave your view after, not instead",
    ],
    contexts: ["work", "study", "social", "family"],
  },
  {
    id: "asking-for-help",
    label: "Asking for help",
    description: "A moment where a direct request would work better than a hint.",
    skillId: "asrt.requests",
    behaviour: "assertiveness",
    mission: "Ask directly for one thing you need today — what it is and when — without apologising for asking.",
    context: "Work, study or home — anywhere a hint has not worked.",
    completionCriteria: [
      "Stated as a request, not a hint",
      "You said what and by when",
      "No apology for asking",
    ],
    contexts: ["work", "study", "family", "social"],
  },
  {
    id: "saying-no",
    label: "Saying no",
    description: "A request you would normally accept reluctantly.",
    skillId: "asrt.no",
    behaviour: "assertiveness",
    mission: "Decline one request today with a clear no and at most one reason.",
    context: "Any request you would normally take on out of habit or guilt.",
    completionCriteria: [
      "The no came in the first sentence",
      "One reason at most",
      "You did not offer a substitute you did not want",
    ],
    contexts: ["work", "study", "family", "social"],
  },
  {
    id: "join-group",
    label: "Joining a conversation",
    description: "An existing group conversation you would normally hover beside.",
    skillId: "grp.joining",
    behaviour: "floorEntry",
    mission: "Join one conversation already in progress by contributing on the topic being discussed.",
    context: "A break, a kitchen, an event — wherever people are already talking.",
    completionCriteria: [
      "You listened first",
      "Your first contribution was on the topic in play",
      "No apology for joining",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "small-talk",
    label: "Keeping small talk going",
    description: "The small exchanges that usually fade after one or two turns.",
    skillId: "conv.start",
    behaviour: "questionQuality",
    mission: "Keep one small-talk conversation going for three exchanges, using one open question.",
    context: "Any brief, ordinary conversation — a queue, a kitchen, before a meeting starts.",
    completionCriteria: [
      "Three back-and-forth exchanges",
      "At least one open question",
      "You ended it deliberately rather than letting it stall",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "deeper-conversation",
    label: "Turning small talk into a real conversation",
    description: "The moment where one more genuine question changes the whole exchange.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "In one small-talk conversation, follow up on one answer with a slightly more personal question — how they found it, not just what happened.",
    context: "A conversation that is pleasant but surface-level so far.",
    completionCriteria: [
      "Your question went one level deeper than the facts",
      "It grew out of something they actually said",
    ],
    contexts: ["social", "work", "study", "strangers"],
  },

  // --- Conversation -----------------------------------------------------------
  // Assertiveness already has three situations. These cover the rest of the
  // conversation domain, which previously had no real-world mission at all.
  {
    id: "ending-the-conversation",
    label: "Ending a conversation",
    description: "The moment you would normally let an exchange drift out instead of closing it.",
    skillId: "conv.ending",
    behaviour: "reciprocity",
    mission: "End one conversation on purpose — say why you are going, say something good, and leave it settled rather than trailing off.",
    context: "A phone call, a catch-up, or the end of a chat that has run its course.",
    completionCriteria: [
      "You signalled that you were coming to a close",
      "You said something warm in the same breath",
      "You did not leave the other person to work out whether it was over",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "moving-topic-on",
    label: "Changing the subject",
    description: "Where a conversation needs to go somewhere else and does not get there.",
    skillId: "conv.transitions",
    behaviour: "topicTransitions",
    mission: "Move one conversation to a new topic out loud, using a bridge back to what you were already discussing.",
    context: "Any conversation that has said what it came to say and has something else to get to.",
    completionCriteria: [
      "You signalled the change rather than simply starting something new",
      "The new topic connected to the old one",
      "You did not abandon the previous thread mid-sentence",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "silence-held",
    label: "A pause you did not fill",
    description: "The gap after something has been said, where the instinct is to rescue it.",
    skillId: "conv.silence",
    behaviour: "listening",
    mission: "In one conversation, let a pause run its full length after the other person finishes, and speak only when you have something to add.",
    context: "Any exchange where a silence would normally get filled — often the moment after something personal.",
    completionCriteria: [
      "You did not speak in the first beat of the silence",
      "What you eventually said came from the pause, not in spite of it",
      "You stayed present rather than looking for an exit",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "asking-remembering",
    label: "Remembering a detail",
    description: "Where a small remembered detail is the whole difference between a conversation and an exchange.",
    skillId: "conv.remembering",
    behaviour: "listening",
    mission: "In one later conversation, bring up a specific thing this person told you before, accurately and at a natural moment.",
    context: "Any repeat meeting with someone you spoke to last week or last month.",
    completionCriteria: [
      "The detail was genuinely theirs",
      "You used it at a natural moment rather than as an opener",
      "It showed you had been paying attention since last time",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },

  // --- Confidence -------------------------------------------------------------
  {
    id: "first-in-the-room",
    label: "Acting first",
    description: "The moment you are waiting for permission that is not going to arrive.",
    skillId: "conf.initiative",
    behaviour: "contribution",
    mission: "Be the first to do one ordinary thing in a room or a thread — greet, suggest, or ask — without waiting to see what others do first.",
    context: "Arriving somewhere, or a moment where everyone is briefly waiting for someone else to start.",
    completionCriteria: [
      "You acted before anyone else did",
      "You did not frame it as a favour or apologise for starting",
      "What you did was small and ordinary",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "finishing-your-sentence",
    label: "Finishing your sentence",
    description: "Being audible enough that the end of the sentence actually arrives.",
    skillId: "conf.speaking-clearly",
    behaviour: "clarity",
    mission: "In one conversation, finish every sentence you start without trailing off or speeding up to get past the end.",
    context: "Anywhere you can feel yourself getting quieter as you reach the point.",
    completionCriteria: [
      "Every sentence you started reached its end",
      "You did not drop your volume to escape finishing",
      "The point you were making was actually audible",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },

  // --- Relationships ----------------------------------------------------------
  {
    id: "keeping-in-touch",
    label: "Keeping in touch",
    description: "The low-cost message that decides whether a friendship is still alive.",
    skillId: "rel.contact",
    behaviour: "followUpQuality",
    mission: "Send one message today to someone you have not spoken to in a while, about something specific rather than a bare check-in.",
    context: "Any friendship or contact you have let go quiet with.",
    completionCriteria: [
      "The message was about something real, not just asking how they are",
      "It asked nothing of them",
      "You sent it rather than meaning to",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "making-the-invitation",
    label: "Making a plan",
    description: "Where an invitation that is easy to decline still fails to become anything.",
    skillId: "rel.invitations",
    behaviour: "clarity",
    mission: "Make one invitation with a specific time and place, and make it genuinely easy to say no to.",
    context: "Any friendship or group you want to see outside the default setting.",
    completionCriteria: [
      "There was a day and a place",
      "Saying no needed no explanation",
      "You did not pile on an apology for asking",
    ],
    contexts: ["social", "online"],
  },
  {
    id: "support-the-way-they-need",
    label: "Offering support",
    description: "The gap between being supportive and being useful.",
    skillId: "rel.support",
    behaviour: "empathy",
    mission: "Offer support once today in the form the other person actually needs — listening, company, or practical help — having asked which.",
    context: "When someone has told you something is hard.",
    completionCriteria: [
      "You established what they wanted rather than assuming",
      "You gave that and not the thing you would have given",
      "You did not rush to make it about you",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "saying-you-cannot",
    label: "Reneging on a plan",
    description: "The moment you have to withdraw, and whether it becomes a silence instead.",
    skillId: "rel.reliability",
    behaviour: "clarity",
    mission: "Tell one person today, as early as you can, that you cannot do something you had said you would.",
    context: "Any commitment you are not going to be able to meet.",
    completionCriteria: [
      "You said it before the deadline, not after",
      "You said plainly that you cannot, rather than leaving it open",
      "You did not invent a reason to soften it",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "noticing-the-signals",
    label: "Giving someone space",
    description: "The signals that someone wants less of you, and the risk of not acting on them.",
    skillId: "rel.boundaries",
    behaviour: "reciprocity",
    mission: "Notice one signal that someone wants space or a lighter touch, and act on it by adjusting rather than by asking what's wrong.",
    context: "When a reply is shorter than usual, a conversation ends early, or someone steps back.",
    completionCriteria: [
      "You noticed without being told",
      "You reduced the demand rather than investigating it",
      "You did not take the signal personally or push back on it",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },

  // --- Empathy ----------------------------------------------------------------
  {
    id: "naming-the-feeling",
    label: "Naming what someone feels",
    description: "The moment where saying what you think they feel is either accurate or intrusive.",
    skillId: "emp.recognition",
    behaviour: "empathy",
    mission: "In one conversation, tentatively name what the other person seems to be feeling, in a way they could disagree with.",
    context: "When something has clearly landed harder than they are showing.",
    completionCriteria: [
      "You named it tentatively rather than as fact",
      "You left room for them to correct you",
      "You did not follow the name with a solution",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "check-instead-of-assume",
    label: "Checking an assumption",
    description: "The interpretation you were about to act on without testing.",
    skillId: "emp.ask-dont-assume",
    behaviour: "empathy",
    mission: "Check one interpretation you were forming, by asking rather than by acting on it.",
    context: "Anywhere you were about to assume you knew what someone meant or wanted.",
    completionCriteria: [
      "You asked rather than proceeded on your reading",
      "The question was genuine, not rhetorical",
      "You were prepared to hear the answer was different",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "their-side",
    label: "Seeing the other side",
    description: "Working out how a situation looks from where the other person is standing.",
    skillId: "emp.perspective",
    behaviour: "empathy",
    mission: "Before responding to one disagreement, say out loud how the other person could reasonably see the situation their way.",
    context: "Any disagreement where you are about to defend your position.",
    completionCriteria: [
      "You described their view as reasonable to someone in it",
      "You did not add a 'but'",
      "You did it before you replied, not as a concession",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },

  // --- Assertiveness ----------------------------------------------------------
  {
    id: "under-pressure",
    label: "Buying time",
    description: "The moment you would normally agree because stopping felt worse than saying yes.",
    skillId: "asrt.pressure",
    behaviour: "assertiveness",
    mission: "Once today, buy time instead of agreeing on the spot — and come back with an answer you actually chose.",
    context: "Any request made on the spot, with someone waiting for an answer.",
    completionCriteria: [
      "You did not give an immediate yes",
      "You said when you would come back to it",
      "The answer you eventually gave was one you chose",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "receiving-criticism",
    label: "Being criticised",
    description: "The first few seconds after being told something is wrong with your work.",
    skillId: "asrt.criticism",
    behaviour: "assertiveness",
    mission: "Receive one piece of criticism without defending yourself, by asking one question about it before you respond.",
    context: "Any moment you are told something about yourself or your work is not right.",
    completionCriteria: [
      "You did not explain or justify in your first reply",
      "You asked a real question about what they meant",
      "You did not agree to something you did not understand",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },

  // --- Group ------------------------------------------------------------------
  {
    id: "letting-them-finish",
    label: "Not interrupting",
    description: "The moment your point surfaces while someone is still mid-sentence.",
    skillId: "grp.no-interrupt",
    behaviour: "interruptionHandling",
    mission: "Let one person finish a whole point today without interrupting, and say it once they have actually finished.",
    context: "Any conversation where you are more ready than whoever is speaking.",
    completionCriteria: [
      "You let the sentence finish",
      "You did not fill the gap afterwards either",
      "Your point still got said",
    ],
    contexts: ["work", "study", "social", "family"],
  },
  {
    id: "taking-the-floor-back",
    label: "Getting the floor back",
    description: "The moment you were cut off and the point was still half-made.",
    skillId: "grp.recover-interrupt",
    behaviour: "interruptionHandling",
    mission: "Reclaim the floor once, calmly, after you have been interrupted — without apology or accusation.",
    context: "Any conversation where you were talking and someone took over.",
    completionCriteria: [
      "You got the floor back rather than dropping the point",
      "You did not open with an apology",
      "You did not name what they did wrong",
    ],
    contexts: ["work", "study", "social", "family"],
  },
  {
    id: "moving-the-discussion",
    label: "Keeping a discussion moving",
    description: "The group conversation that is going in circles and nobody will stop it.",
    skillId: "grp.facilitate",
    behaviour: "clarity",
    mission: "Move one stalled group discussion towards a decision, without taking it over.",
    context: "Any group conversation that has stopped making progress.",
    completionCriteria: [
      "You named what the group was trying to settle",
      "You did not dominate to get there",
      "The discussion moved towards a decision rather than sideways",
    ],
    contexts: ["work", "study"],
  },

  // --- Difficult conversations -------------------------------------------------
  {
    id: "repairing-a-misunderstanding",
    label: "Repairing a misunderstanding",
    description: "Where something has gone wrong and nobody has said so.",
    skillId: "diff.misunderstanding",
    behaviour: "conversationalRepair",
    mission: "Surface one misunderstanding early — name what went wrong and what you think you both meant.",
    context: "Any conversation where you can tell you are not on the same page.",
    completionCriteria: [
      "You raised it rather than working around it",
      "You said your part without assigning blame",
      "You checked what they meant rather than asserting it",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "apologising-well",
    label: "Apologising",
    description: "The apology that either names the thing or explains it away.",
    skillId: "diff.apologising",
    behaviour: "conversationalRepair",
    mission: "Apologise once for one specific thing, naming what you did, without excuses and without punishing yourself.",
    context: "Anywhere you have actually got something wrong and it matters.",
    completionCriteria: [
      "You named the specific thing you did",
      "You did not explain it away",
      "You did not over-apologise or ask for reassurance",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "staying-level",
    label: "Criticised in front of others",
    description: "Being told something is wrong where other people can hear it.",
    skillId: "diff.criticism",
    behaviour: "assertiveness",
    mission: "Stay engaged and level through one public criticism — ask a question about it, and do not withdraw or over-correct.",
    context: "Any setting where the criticism is not private.",
    completionCriteria: [
      "You stayed in the exchange",
      "Your reply was about the substance, not your standing",
      "You did not apologise repeatedly or vanish",
    ],
    contexts: ["work", "study", "social", "family"],
  },
  {
    id: "taking-a-no",
    label: "Being turned down",
    description: "The moment a no lands and the relationship still has to survive it.",
    skillId: "diff.rejection",
    behaviour: "reciprocity",
    mission: "Take one no today without argument — accept it, stay warm, and leave the other person room to say yes another time.",
    context: "Any request, invitation or offer that is declined.",
    completionCriteria: [
      "You accepted it in the first response",
      "You did not argue, probe, or list reasons it should change",
      "You left the door open without making it their problem",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "after-an-embarrassment",
    label: "After a mistake in public",
    description: "The moment after you have said something you wish you had not.",
    skillId: "diff.embarrassment",
    behaviour: "conversationalRepair",
    mission: "Carry on through one embarrassing moment without leaving the room or the conversation.",
    context: "Any moment after you have said or done something visibly awkward.",
    completionCriteria: [
      "You stayed",
      "You acknowledged it once rather than repeatedly",
      "The conversation carried on past it",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "changing-channel",
    label: "Ending a conversation that keeps failing",
    description: "When an exchange has stopped working and neither of you has said so.",
    skillId: "diff.breakdown",
    behaviour: "conversationalRepair",
    mission: "Recognise one conversation that is going nowhere, reset it or change the channel, rather than pushing through the failure.",
    context: "Any exchange where you are both talking past each other.",
    completionCriteria: [
      "You named the reset rather than pretending nothing was wrong",
      "You changed something — the topic, the format, or the setting",
      "You did not keep pushing the same thread to failure",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },

  // --- Digital ----------------------------------------------------------------
  {
    id: "answerable-message",
    label: "Writing a message someone can answer",
    description: "The message that leaves someone guessing what you want from it.",
    skillId: "dig.messaging",
    behaviour: "clarity",
    mission: "Write one message today that makes it obvious what you want from the other person.",
    context: "Any message where you have been left waiting for a reply.",
    completionCriteria: [
      "The ask is visible in the message itself",
      "It does not depend on them inferring the point",
      "It is short enough to answer without effort",
    ],
    contexts: ["work", "study", "social", "online"],
  },
  {
    id: "compensating-for-tone",
    label: "Tone in text",
    description: "Where a plain sentence reads colder than you meant it.",
    skillId: "dig.tone",
    behaviour: "empathy",
    mission: "Send one message today that would read as sharp in plain text, and add what the medium leaves out so the intent survives.",
    context: "Any message where warmth would otherwise be lost on the way.",
    completionCriteria: [
      "You anticipated the colder reading",
      "You added something the text left out — not a wall of emoji",
      "The message still says what it needed to say",
    ],
    contexts: ["work", "study", "online"],
  },
  {
    id: "group-chat-you",
    label: "A group chat you are in",
    description: "Between dominating it and disappearing from it.",
    skillId: "dig.group-chats",
    behaviour: "contribution",
    mission: "Contribute to one group chat today — add something the others have not said, without taking it over.",
    context: "Any group chat where you are either everywhere or nowhere.",
    completionCriteria: [
      "You added something new rather than reacting",
      "You did not dominate the run of it",
      "You did not disappear either",
    ],
    contexts: ["work", "study", "social", "online"],
  },
  {
    id: "the-follow-up-message",
    label: "Following up once",
    description: "The second message that either gets a reply or confirms they are not replying.",
    skillId: "dig.follow-ups",
    behaviour: "followUpQuality",
    mission: "Follow up once, usefully, after an unanswered message — and then genuinely stop.",
    context: "Any message you have sent that has not been answered.",
    completionCriteria: [
      "The follow-up added something rather than just asking again",
      "You sent it once",
      "You did not send a third",
    ],
    contexts: ["work", "study", "online"],
  },
  {
    id: "availability",
    label: "Setting expectations about replying",
    description: "Where an unspoken expectation about message timing quietly becomes resentment.",
    skillId: "dig.boundaries",
    behaviour: "reciprocity",
    mission: "Set one clear expectation about when you reply, in a way that leaves room for the other person's own habits.",
    context: "Any relationship where message timing has become a thing.",
    completionCriteria: [
      "You stated it as an expectation rather than a rule",
      "You left the other person's habits intact",
      "You also treated their stated timing as real",
    ],
    contexts: ["work", "study", "social", "online"],
  },

  // --- Leadership -------------------------------------------------------------
  {
    id: "starting-the-gap",
    label: "Stepping into a gap",
    description: "The moment a group needs someone to begin and nobody has.",
    skillId: "lead.initiative",
    behaviour: "contribution",
    mission: "Start one thing today that nobody else was going to start — a meeting, a task, or a conversation.",
    context: "Any group or team where something has been sitting unstarted.",
    completionCriteria: [
      "You started it rather than suggesting that someone might",
      "You did not wait for a better moment",
      "It would not have happened otherwise",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "handing-it-over",
    label: "Delegating",
    description: "The handover that transfers work without transferring clarity.",
    skillId: "lead.delegation",
    behaviour: "clarity",
    mission: "Hand one piece of work to someone else with the context and the authority to actually do it.",
    context: "Any time you are about to pass work on.",
    completionCriteria: [
      "You said what good looked like, not just what the task was",
      "You gave the authority, not only the instructions",
      "You said when you would check in, rather than hovering",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "crediting-someone",
    label: "Recognising a contribution",
    description: "Praise that lands as real rather than as a formality.",
    skillId: "lead.encouragement",
    behaviour: "relevance",
    mission: "Recognise one person's contribution specifically enough that they can tell you actually noticed it.",
    context: "Any setting where someone has done something worth naming.",
    completionCriteria: [
      "You named the specific thing, not the person in general",
      "It was proportionate and credible",
      "You did not make it about yourself",
    ],
    contexts: ["work", "study", "social", "family"],
  },
  {
    id: "announcing-a-decision",
    label: "Announcing a decision",
    description: "The decision that lands badly without its reasoning.",
    skillId: "lead.decisions",
    behaviour: "clarity",
    mission: "Announce one decision together with the reasoning behind it and what it changes for people.",
    context: "Any decision that affects other people and has not been explained.",
    completionCriteria: [
      "You said what was decided",
      "You said why, in terms that would make sense to the person hearing it",
      "You named what it means for them",
    ],
    contexts: ["work", "study"],
  },

  // --- Non-verbal -------------------------------------------------------------
  // These behaviours are not heard, so the mission is deliberately about the
  // room rather than the words: the point is to test the behaviour somewhere
  // real, and the transcript says nothing about how it looked.
  {
    id: "holding-the-floor",
    label: "Holding eye contact",
    description: "The pattern of looking away the whole time, or staring your way through it.",
    skillId: "nv.eye-contact",
    behaviour: "listening",
    mission: "In one conversation, hold comfortable, intermittent eye contact — enough to be present, in bursts rather than a stare.",
    context: "Any one-to-one conversation, particularly with someone new.",
    completionCriteria: [
      "You looked up more than once, in short bursts",
      "You did not hold it unbroken or avoid it entirely",
      "You looked away without it being a withdrawal",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "body-turned",
    label: "Turning towards them",
    description: "Where the body is somewhere else while the conversation is here.",
    skillId: "nv.posture",
    behaviour: "listening",
    mission: "In one conversation, keep your body oriented towards the other person and let it settle — no phone, no turning to the door.",
    context: "Any one-to-one conversation where you might otherwise drift.",
    completionCriteria: [
      "Your body stayed oriented towards them",
      "You let it settle rather than holding yourself tensely",
      "You did not pick up a phone or turn to the door",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "face-showing-it",
    label: "Letting your face show",
    description: "The flat expression that leaves the speaker with no feedback.",
    skillId: "nv.expression",
    behaviour: "listening",
    mission: "In one conversation, let your face show that you are following — respond to what is being said rather than holding a neutral mask.",
    context: "Any conversation where someone is telling you something.",
    completionCriteria: [
      "Your expression moved with what they were saying",
      "You reacted to at least one point without speaking",
      "You did not hold a fixed neutral expression throughout",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "voice-reaching-the-end",
    label: "Holding your voice to the end",
    description: "The sentence that fades out exactly where the point is.",
    skillId: "nv.vocal-clarity",
    behaviour: "clarity",
    mission: "Speak one sentence today and hold your volume all the way to the final word.",
    context: "Anywhere you notice your voice dropping at the end of a sentence.",
    completionCriteria: [
      "The last word was as audible as the first",
      "You did not trail off or swallow the ending",
      "You finished rather than tapering",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "slowing-at-the-point",
    label: "Slowing down where it counts",
    description: "Speeding through the part that actually needed to land.",
    skillId: "nv.pace",
    behaviour: "clarity",
    mission: "In one explanation, speak at a pace that can be followed, and slow down deliberately at the one point that matters most.",
    context: "Anywhere you are explaining something to someone who needs to follow it.",
    completionCriteria: [
      "You slowed at the point you wanted to land",
      "The rest stayed at a followable pace",
      "You did not speed up from nerves across the whole thing",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "landing-the-emphasis",
    label: "Carrying meaning in your voice",
    description: "Where every sentence arrives with exactly the same weight.",
    skillId: "nv.variation",
    behaviour: "clarity",
    mission: "In one conversation, vary your pitch and emphasis so the thing you mean most actually sounds like the thing you mean most.",
    context: "Any conversation where your delivery has been flat.",
    completionCriteria: [
      "Something you said carried noticeably more weight",
      "The variation tracked meaning rather than arriving at random",
      "You did not add a verbal tic to compensate",
    ],
    contexts: ["work", "study", "social", "family", "strangers"],
  },
  {
    id: "matching-distance",
    label: "Physical distance",
    description: "The gap that is right until the other person moves.",
    skillId: "nv.space",
    behaviour: "reciprocity",
    mission: "In one conversation, notice how far away you are standing and adjust it when the other person shifts theirs.",
    context: "Any in-person conversation where the distance is easy to get wrong.",
    completionCriteria: [
      "You noticed the distance between you",
      "You adjusted when they adjusted",
      "You did not crowd them or step back defensively",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },

  // --- Remaining conversation, confidence and relationships -------------------
  {
    id: "a-short-story",
    label: "Telling a story",
    description: "The anecdote that is either too long or too pointless.",
    skillId: "conv.storytelling",
    behaviour: "relevance",
    mission: "Tell one short story in a conversation, with a point to it, sized to the moment rather than to your need to tell it.",
    context: "Any conversation where a story fits and there is room for it.",
    completionCriteria: [
      "The story had a point",
      "It was shorter than the moment allowed",
      "You did not keep going past the point",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "humour-that-includes",
    label: "Using humour",
    description: "The joke that lands badly and cannot be taken back.",
    skillId: "conv.humour",
    behaviour: "empathy",
    mission: "Use light humour once today that puts everyone in it, including you, rather than aiming at anyone.",
    context: "Any relaxed moment where humour would fit.",
    completionCriteria: [
      "The humour included rather than targeted",
      "You were inside it too",
      "You dropped it if it did not land rather than pushing",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "acting-while-nervous",
    label: "Doing it while nervous",
    description: "The moment where the nerves arrive and the plan is to not speak.",
    skillId: "conf.nervousness",
    behaviour: "assertiveness",
    mission: "Do one thing you prepared for today while nervous, rather than waiting for the nerves to go.",
    context: "Any moment you have been dreading.",
    completionCriteria: [
      "You acted before the nerves settled",
      "You had prepared rather than trying to suppress the feeling",
      "You did not rehearse your way out of doing it",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "walking-in",
    label: "Walking into a group",
    description: "The arrival where you would normally hover at the edge.",
    skillId: "conf.joining",
    behaviour: "floorEntry",
    mission: "Walk into one room or conversation and join it at a natural seam, without waiting to be introduced.",
    context: "Arriving anywhere people are already talking.",
    completionCriteria: [
      "You joined without waiting for an introduction",
      "You entered on the topic in play",
      "You did not hover at the edge once you were in",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "becoming-a-friend",
    label: "Turning contact into friendship",
    description: "The repeat contact that has stayed politely formal.",
    skillId: "rel.friendship",
    behaviour: "reciprocity",
    mission: "Do one thing with someone you keep meeting that moves you out of the polite category — outside the setting you already share.",
    context: "Anyone you see regularly but only ever in the same room.",
    completionCriteria: [
      "You did something outside the usual setting",
      "It required some initiative from you",
      "It was an invitation, not an ambush",
    ],
    contexts: ["work", "study", "social"],
  },
  {
    id: "what-matters-to-them",
    label: "Asking what matters to them",
    description: "The conversation about trivia that could have been about something real.",
    skillId: "rel.interest",
    behaviour: "followUpQuality",
    mission: "Ask one person today what actually matters to them, and follow the answer further than the first reply.",
    context: "Any conversation where the subject is safe and you want it not to be.",
    completionCriteria: [
      "You asked about what mattered to them",
      "You went past the first answer",
      "You did not redirect it to something more convenient",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "balance-over-time",
    label: "Keeping it balanced",
    description: "The long imbalance that neither of you has named.",
    skillId: "rel.reciprocity",
    behaviour: "reciprocity",
    mission: "Over one relationship this week, notice whether giving and receiving are roughly even, and change something if they are not.",
    context: "Any relationship where one side has been doing more for a while.",
    completionCriteria: [
      "You noticed the balance without it being pointed out",
      "You changed something rather than only observing",
      "You did not do it as a favour that was then held over them",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "matching-what-they-need",
    label: "Matching your response",
    description: "The wrong response to the right moment — too much, or not enough.",
    skillId: "emp.responses",
    behaviour: "empathy",
    mission: "Match one response to what the person actually needed at the time, rather than to what you usually offer.",
    context: "Any moment where someone has just told you something.",
    completionCriteria: [
      "You chose the response for the moment, not out of habit",
      "You did not default to advice",
      "You were responsive to what they showed you",
    ],
    contexts: ["work", "study", "social", "family", "strangers", "online"],
  },
  {
    id: "taking-the-lead",
    label: "Taking responsibility for direction",
    description: "The group waiting for someone to decide and nobody doing it.",
    skillId: "grp.leadership",
    behaviour: "clarity",
    mission: "Take responsibility for the direction of one group — set the direction, not just the agenda.",
    context: "Any group where nobody is steering and the discussion is drifting.",
    completionCriteria: [
      "You said what the group was doing, not just when",
      "You invited disagreement rather than ruling",
      "You did not hand the steering straight back",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "message-length",
    label: "Matching message length",
    description: "The three-line reply to a one-line message, or the reverse.",
    skillId: "dig.length",
    behaviour: "reciprocity",
    mission: "Match the length of one message today to what the other person wrote and to what the medium suits.",
    context: "Any exchange where the reply length does not match what came before.",
    completionCriteria: [
      "Your reply was proportionate to theirs",
      "It suited a text rather than a letter",
      "You did not write a paragraph to a one-liner out of habit",
    ],
    contexts: ["work", "study", "social", "online"],
  },
  {
    id: "plans-that-happen",
    label: "Making plans that happen",
    description: "The text conversation that never becomes an actual meeting.",
    skillId: "dig.invitations",
    behaviour: "clarity",
    mission: "Turn one thread of messages into a real plan with a day and a place in it.",
    context: "Any group chat that keeps circling without settling on anything.",
    completionCriteria: [
      "There was a day and a place in it",
      "It was proposed rather than implied",
      "You did not leave it as a maybe",
    ],
    contexts: ["social", "online"],
  },
  {
    id: "message-volume",
    label: "How much you message",
    description: "The volume that has drifted without either of you deciding it.",
    skillId: "dig.volume",
    behaviour: "reciprocity",
    mission: "Match your message volume to the relationship this week — fewer, or more, in proportion to what that relationship actually is.",
    context: "Any contact where you have been sending more, or less, than they have.",
    completionCriteria: [
      "You matched the volume to the relationship rather than to your mood",
      "You noticed the imbalance before acting on it",
      "You did not use messages to substitute for meeting",
    ],
    contexts: ["social", "online"],
  },
  {
    id: "reaching-a-decision",
    label: "Getting to a decision",
    description: "The discussion that has been going for an hour without concluding.",
    skillId: "lead.facilitation",
    behaviour: "clarity",
    mission: "Run one discussion so that it actually reaches a decision, and be clear about what is still open when it does.",
    context: "Any meeting or group conversation that has been running long.",
    completionCriteria: [
      "A decision was reached, or the open questions were named",
      "You did not dominate to get there",
      "You made the state of it explicit rather than letting it drift",
    ],
    contexts: ["work", "study"],
  },
] as const satisfies readonly Situation[];

export type SituationId = (typeof SITUATIONS)[number]["id"];

const BY_ID = new Map<string, Situation>(SITUATIONS.map((item) => [item.id, item]));

export function getSituation(id: string | null | undefined): Situation | undefined {
  return id ? BY_ID.get(id) : undefined;
}

function difficultyFor(state?: UserSkillState): 1 | 2 | 3 | 4 | 5 {
  const value = Math.round(state?.difficultyTolerance ?? 2);
  return Math.min(5, Math.max(1, value)) as 1 | 2 | 3 | 4 | 5;
}

/**
 * Turn a situation into an ordinary challenge.
 *
 * The point of going through the normal ChallengeAttempt pipeline rather than
 * inventing a parallel one is that a situation mission then behaves like every
 * other mission: same reminders, same reflections, same retention rules, same
 * evidence. One loop, not two.
 */
export function buildSituationChallenge(situation: Situation, state?: UserSkillState): Challenge {
  return {
    id: "gps." + situation.id,
    skillId: situation.skillId,
    behaviour: situation.behaviour,
    difficulty: difficultyFor(state),
    objective: situation.mission,
    context: situation.context,
    completionCriteria: [...situation.completionCriteria],
    reflectionPrompt: "What happened after you tried it?",
    contexts: [...situation.contexts],
    generated: true,
  };
}

export type SupportMode = "guided" | "light-touch" | "self-directed";

export interface SituationalMetrics {
  missionCount: number;
  checkinCount: number;
  /** Check-ins where the moment actually arose. */
  opportunityCount: number;
  attemptCount: number;
  heldCount: number;
  averageEase: number | null;
  /** Self-reported. Null until there has been at least one opportunity. */
  holdRate: number | null;
  mode: SupportMode;
  modeLabel: string;
  modeDetail: string;
}

/** What the evidence supports. Deliberately coarser than a score. */
export type TransferStatus = "not-tested" | "first-signal" | "holding" | "mixed";

export interface TransferMapItem {
  situation: Situation;
  checkinCount: number;
  opportunityCount: number;
  heldCount: number;
  holdRate: number | null;
  averageEase: number | null;
  status: TransferStatus;
  statusLabel: string;
  detail: string;
}

export interface BridgeRecommendation {
  situation: Situation;
  reason: string;
  basis: "same-behaviour" | "untested" | "repeat";
}

function average(values: number[]): number | null {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function situationIdForAttempt(attempt: ChallengeAttempt): string | undefined {
  if (attempt.situationId) return attempt.situationId;
  if (attempt.challengeId.startsWith("gps.")) return attempt.challengeId.slice("gps.".length);
  return undefined;
}

function checkinForAttempt(attempt: ChallengeAttempt, reflections: Reflection[]): SocialGpsCheckin | undefined {
  const reflection = reflections
    .filter((item) => item.subject.kind === "challenge" && item.subject.attemptId === attempt.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return reflection?.socialGps;
}

function mapStatus(checkins: number, opportunities: number, held: number, rate: number | null): TransferStatus {
  if (checkins === 0) return "not-tested";
  if (opportunities === 0) return "not-tested";
  if (held === 1 && opportunities === 1) return "first-signal";
  if (held >= 2 && rate !== null && rate >= 0.5) return "holding";
  return "mixed";
}

const STATUS_LABEL: Record<TransferStatus, string> = {
  "not-tested": "Not tested",
  "first-signal": "First signal",
  holding: "Holding",
  mixed: "Mixed",
};

function mapDetail(input: {
  checkins: number;
  opportunities: number;
  held: number;
  status: TransferStatus;
  ease: number | null;
}): string {
  if (input.checkins === 0) return "No real-world check-in yet.";
  if (input.opportunities === 0) return "The moment has not come up yet — which is a fact about the week, not about you.";
  const moments =
    input.held + " of " + input.opportunities + " moment" + (input.opportunities === 1 ? "" : "s");
  const ease = input.ease === null ? "" : " · ease " + input.ease.toFixed(1) + "/5";
  if (input.status === "holding") return moments + " held and the conversation continued" + ease + ".";
  if (input.status === "mixed") return moments + " held so far — another small try would show more than one occasion can.";
  if (input.status === "first-signal") return moments + " held — one more check-in would sharpen this.";
  return moments + " held so far" + ease + ".";
}

/**
 * The situation-by-situation map, built entirely from check-ins the user filed.
 */
export function transferMap(attempts: ChallengeAttempt[], reflections: Reflection[]): TransferMapItem[] {
  const bySituation = new Map<string, SocialGpsCheckin[]>();

  for (const attempt of attempts) {
    if (attempt.source !== "social-gps") continue;
    const situation = getSituation(situationIdForAttempt(attempt));
    const checkin = checkinForAttempt(attempt, reflections);
    if (!situation || !checkin) continue;
    const current = bySituation.get(situation.id) ?? [];
    current.push(checkin);
    bySituation.set(situation.id, current);
  }

  return SITUATIONS.map((situation) => {
    const checkins = bySituation.get(situation.id) ?? [];
    const opportunities = checkins.filter((checkin) => checkin.remembered !== "no-opportunity");
    const held = opportunities.filter(
      (checkin) =>
        (checkin.remembered === "yes" || checkin.remembered === "partly") &&
        checkin.conversation === "continued",
    ).length;
    const holdRate = opportunities.length > 0 ? held / opportunities.length : null;
    const ease = average(checkins.map((checkin) => checkin.ease));
    const status = mapStatus(checkins.length, opportunities.length, held, holdRate);
    return {
      situation,
      checkinCount: checkins.length,
      opportunityCount: opportunities.length,
      heldCount: held,
      holdRate,
      averageEase: ease,
      status,
      statusLabel: STATUS_LABEL[status],
      detail: mapDetail({ checkins: checkins.length, opportunities: opportunities.length, held, status, ease }),
    };
  });
}

/**
 * Choose the next situation worth trying.
 *
 * When a behaviour has held, the cleanest next test is the same behaviour in a
 * different room: same skill, different scene, which is the closest thing to a
 * real transfer test a person can run on themselves. Once every situation has a
 * signal, repeat the least-supported one.
 */
export function nextBridge(attempts: ChallengeAttempt[], reflections: Reflection[]): BridgeRecommendation | null {
  const map = transferMap(attempts, reflections);
  const untested = map.filter((item) => item.status === "not-tested");

  const holding = map
    .filter((item) => item.status === "holding")
    .sort((a, b) => b.heldCount - a.heldCount || (b.holdRate ?? 0) - (a.holdRate ?? 0))[0];

  // Bridge on a behaviour only once it genuinely holds somewhere.
  //
  // The reason text says "clean test of whether it travels", which is a claim
  // about something already working in one room. A behaviour seen once — one
  // remembered, continued, unremarkable occasion — has not been shown to hold,
  // so moving it to a new room is not a transfer test, it is a second first
  // attempt presented as progress. Falling back to the latest situation's
  // behaviour made exactly that happen: a single ordinary check-in at
  // "presentation" produced a "does it travel?" recommendation for clarity.
  // With no holding behaviour the honest answer is a plain untested situation.
  const behaviourToBridge = holding?.situation.behaviour;

  const sameBehaviourUntested = behaviourToBridge
    ? untested.find((item) => item.situation.behaviour === behaviourToBridge)
    : undefined;
  if (sameBehaviourUntested) {
    return {
      situation: sameBehaviourUntested.situation,
      basis: "same-behaviour",
      reason:
        "Same " +
        behaviourLabel(sameBehaviourUntested.situation.behaviour).toLowerCase() +
        ", different room — a clean test of whether it travels.",
    };
  }

  if (untested[0]) {
    return {
      situation: untested[0].situation,
      basis: "untested",
      reason: "A new situation gives you the next place to find out whether the behaviour travels.",
    };
  }

  const mixed = map
    .filter((item) => item.status === "mixed")
    .sort((a, b) => (a.holdRate ?? 1) - (b.holdRate ?? 1) || a.checkinCount - b.checkinCount)[0];
  if (mixed) {
    return {
      situation: mixed.situation,
      basis: "repeat",
      reason: "The evidence here is mixed — one more small try says more than the last occasion did.",
    };
  }

  const early = map
    .filter((item) => item.status === "first-signal" && item.opportunityCount > 0)
    .sort((a, b) => a.checkinCount - b.checkinCount)[0];
  return early
    ? {
        situation: early.situation,
        basis: "repeat",
        reason: "Still an early signal — one more check-in would make this map more trustworthy.",
      }
    : null;
}

/**
 * Summarise what has held, and decide how much prompting is still warranted.
 *
 * The step down to self-directed is deliberately conservative: three held
 * moments, all self-reported. Ramping the app's own help is the one thing the
 * product is trying to earn, so it stops helping on the same evidence it uses
 * to claim progress — and it says which evidence that was.
 */
export function situationalMetrics(attempts: ChallengeAttempt[], reflections: Reflection[]): SituationalMetrics {
  const missions = attempts.filter((attempt) => attempt.source === "social-gps");
  const checkins = missions
    .map((attempt) => checkinForAttempt(attempt, reflections))
    .filter((checkin): checkin is SocialGpsCheckin => Boolean(checkin));
  const opportunities = checkins.filter((checkin) => checkin.remembered !== "no-opportunity");
  const attemptsMade = checkins.filter((checkin) => checkin.remembered !== "no" && checkin.remembered !== "no-opportunity");
  const held = opportunities.filter(
    (checkin) =>
      (checkin.remembered === "yes" || checkin.remembered === "partly") &&
      checkin.conversation === "continued",
  );
  const ease = average(checkins.map((checkin) => checkin.ease));
  const holdRate = opportunities.length > 0 ? held.length / opportunities.length : null;

  let mode: SupportMode = "guided";
  if (held.length >= 3) mode = "self-directed";
  else if (checkins.length > 0) mode = "light-touch";

  const copy: Record<SupportMode, { label: string; detail: string }> = {
    guided: {
      label: "Guided",
      detail: "One clear mission at a time. Rapport is still learning what carries into your real conversations.",
    },
    "light-touch": {
      label: "Light touch",
      detail: "You have checked in from a real situation now. Missions stay small and the extra explanation steps back.",
    },
    "self-directed": {
      label: "Self-directed",
      detail:
        "This has held across three real moments, by your own report. Rapport will step back and prompt less.",
    },
  };

  return {
    missionCount: missions.length,
    checkinCount: checkins.length,
    opportunityCount: opportunities.length,
    attemptCount: attemptsMade.length,
    heldCount: held.length,
    averageEase: ease,
    holdRate,
    mode,
    modeLabel: copy[mode].label,
    modeDetail: copy[mode].detail,
  };
}

// ---------------------------------------------------------------------------
// The behaviour × context transfer map.
//
// "Where does this skill actually work in my life?" is the question the
// product increasingly exists to answer. The rows are behaviour by room —
// speaking up in class, with friends, in new groups — because a skill that
// holds in one room and has never been tried in another is exactly what the
// next mission should test.
//
// Provenance travels with every row. These numbers come from the user's own
// recollection, and the copy says so in the same weight as the number itself.
// ---------------------------------------------------------------------------

export type EvidenceProvenance = "self-report" | "app-evaluation" | "human-validated";

export const PROVENANCE_LABELS: Record<EvidenceProvenance, string> = {
  "self-report": "Based on your own report",
  "app-evaluation": "Based on your practice conversation",
  "human-validated": "Checked by a person",
};

export interface BehaviourContextEvidence {
  situationId: string;
  label: string;
  status: TransferStatus;
  statusLabel: string;
  detail: string;
  provenance: EvidenceProvenance;
  provenanceLabel: string;
}

export interface BehaviourTransferRow {
  behaviour: BehaviourKey;
  label: string;
  contexts: BehaviourContextEvidence[];
  /** One plain line: where it holds, where it is untested. */
  summary: string;
}

export function behaviourTransferMap(
  attempts: ChallengeAttempt[],
  reflections: Reflection[],
): BehaviourTransferRow[] {
  const map = transferMap(attempts, reflections);
  const byBehaviour = new Map<BehaviourKey, TransferMapItem[]>();
  for (const item of map) {
    const list = byBehaviour.get(item.situation.behaviour) ?? [];
    list.push(item);
    byBehaviour.set(item.situation.behaviour, list);
  }

  const rows: BehaviourTransferRow[] = [];
  for (const [behaviour, items] of byBehaviour) {
    const contexts = items.map((item) => ({
      situationId: item.situation.id,
      label: item.situation.label,
      status: item.status,
      statusLabel: item.statusLabel,
      detail: item.detail,
      // The consumer app has no observer in the room and no human rater. Every
      // row here is a self-report, and says so.
      provenance: "self-report" as EvidenceProvenance,
      provenanceLabel: PROVENANCE_LABELS["self-report"],
    }));
    const holding = contexts.filter((item) => item.status === "holding").length;
    const mixed = contexts.filter((item) => item.status === "mixed").length;
    const untested = contexts.filter((item) => item.status === "not-tested").length;
    const parts: string[] = [];
    if (holding > 0) parts.push(`holding in ${holding} context${holding === 1 ? "" : "s"}`);
    if (mixed > 0) parts.push(`mixed in ${mixed}`);
    const early = contexts.filter((item) => item.status === "first-signal").length;
    if (early > 0) parts.push(`first signal in ${early}`);
    if (untested > 0) parts.push(`not tried in ${untested}`);
    rows.push({
      behaviour,
      label: behaviourLabel(behaviour),
      contexts,
      summary: parts.length > 0 ? parts.join(" · ") : "No real-world evidence yet.",
    });
  }
  return rows.sort((a, b) => a.behaviour.localeCompare(b.behaviour));
}

// ---------------------------------------------------------------------------
// Mission planning: the real-world mission generated from the user's actual
// life — the skill being trained, the behaviour being measured, their selected
// contexts, recent difficulty, previous mission outcomes, situations already
// attempted, and situations where the behaviour has not yet transferred.
// ---------------------------------------------------------------------------

export interface MissionPlanInput {
  /** The skill today is built around. */
  focusSkillId: Id;
  states: UserSkillState[];
  /** Contexts the user selected — their actual week. */
  contexts: TrainingContext[];
  attempts: ChallengeAttempt[];
  reflections: Reflection[];
  now: IsoInstant;
}

export interface MissionPlan {
  situation: Situation;
  challenge: Challenge;
  behaviour: BehaviourKey;
  skillId: Id;
  difficulty: 1 | 2 | 3 | 4 | 5;
  /** Why Rapport picked this one, in plain words. */
  reason: string;
  /** What counts as a successful first attempt. */
  successDefinition: string;
  /** Same behaviour, different room — for when today's suggestion does not fit. */
  alternatives: Situation[];
}

function situationIdOf(attempt: ChallengeAttempt): string | undefined {
  return situationIdForAttempt(attempt);
}

export function planMission(input: MissionPlanInput): MissionPlan | null {
  const state = input.states.find((item) => item.skillId === input.focusSkillId);
  const behaviour = behaviourForSkill(input.focusSkillId);
  const candidates = SITUATIONS.filter(
    (situation) =>
      situation.skillId === input.focusSkillId || (behaviour && situation.behaviour === behaviour),
  );
  const relevant = candidates.filter((situation) =>
    situation.contexts.some((context) => input.contexts.includes(context)),
  );
  const pool = relevant.length > 0 ? [...relevant] : [...candidates];
  if (pool.length === 0) return null;

  const map = transferMap(input.attempts, input.reflections);
  const statusOf = new Map(map.map((item) => [item.situation.id, item.status]));
  const attempted = new Set(
    input.attempts
      .map(situationIdOf)
      .filter((id): id is string => Boolean(id)),
  );
  const recent = new Set(
    input.attempts
      .slice(-3)
      .map(situationIdOf)
      .filter((id): id is string => Boolean(id)),
  );

  // Strongest first: a behaviour that holds somewhere but is untested here is
  // the deliberate nearby-context test. Then a genuinely new room. Then the
  // least-supported room. Rooms used in the last few missions step back.
  const holdingSomewhere = map.some((item) => item.status === "holding");
  const score = (situation: (typeof SITUATIONS)[number]): number => {
    const status = statusOf.get(situation.id) ?? "not-tested";
    let value = 0;
    if (status === "not-tested" && holdingSomewhere) value += 4;
    if (status === "not-tested") value += 2;
    if (status === "mixed") value += 1;
    if (!attempted.has(situation.id)) value += 1;
    if (recent.has(situation.id)) value -= 3;
    if (situation.contexts.some((context) => input.contexts.includes(context))) value += 1;
    return value;
  };
  const ordered = [...pool].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
  const chosen = ordered[0];
  if (!chosen) return null;

  // Size the difficulty to recent real experience, not only to the estimate.
  const recentOutcomes = input.attempts
    .filter((attempt) => attempt.completedAt)
    .slice(-2)
    .map((attempt) => attempt.outcome);
  const base = Math.round(Math.min(5, Math.max(1, state?.difficultyTolerance ?? 2))) as 1 | 2 | 3 | 4 | 5;
  const adjustment =
    recentOutcomes.length >= 2 && recentOutcomes.every((outcome) => outcome === "yes")
      ? 1
      : recentOutcomes[recentOutcomes.length - 1] === "no"
        ? -1
        : 0;
  const difficulty = Math.min(5, Math.max(1, base + adjustment)) as 1 | 2 | 3 | 4 | 5;

  const status = statusOf.get(chosen.id) ?? "not-tested";
  const behaviourName = behaviourLabel(chosen.behaviour);
  const titled = behaviourName.charAt(0).toUpperCase() + behaviourName.slice(1);
  const holdingRoom = map.find((item) => item.situation.behaviour === chosen.behaviour && item.status === "holding");
  let reason: string;
  if (status === "not-tested" && holdingRoom) {
    reason = `${titled} is holding at ${holdingRoom.situation.label}. ${chosen.label} is a nearby context it has never been tested in — the cleanest way to see whether it travels.`;
  } else if (status === "not-tested") {
    reason = `You are working on ${behaviourName}. This is a real situation for it that has not been tested yet — and it fits the contexts you chose.`;
  } else if (status === "mixed") {
    reason = `${titled} has been mixed here. One more small, specific try says more than a new setting would.`;
  } else {
    reason = `Matches the behaviour you are training — ${behaviourName} — at a level close to what you have been handling recently.`;
  }

  const challenge: Challenge = {
    ...buildSituationChallenge(chosen, state),
    difficulty,
  };
  const successDefinition =
    chosen.completionCriteria.join(" · ") +
    ". Doing those counts as a successful first attempt — how they respond is recorded, but it is not the pass mark.";

  return {
    situation: chosen,
    challenge,
    behaviour: chosen.behaviour,
    skillId: chosen.skillId,
    difficulty,
    reason,
    successDefinition,
    alternatives: ordered.slice(1, 4).map((situation) => situation),
  };
}
