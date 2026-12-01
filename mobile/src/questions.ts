import type { PendingPermission } from './types';
import { isExitPlanMode } from './plan';

// An agent's questions (Claude's AskUserQuestion, Codex's request_user_input),
// asked one at a time in the reply box's place as on the Mac
// (Abstract/Features/Chat/QuestionViews.swift, AbstractCore's AgentQuestion).

export type QuestionOption = { label: string; description?: string; preview?: string };
export type AgentQuestion = { question: string; header?: string; options: QuestionOption[]; multiSelect: boolean };

const nonEmpty = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;

export const isQuestionTool = (toolName?: string | null): boolean =>
  toolName === 'AskUserQuestion' || toolName === 'request_user_input';

/** Codex takes an answer for every question, or none at all. */
export const answersEveryQuestion = (toolName?: string | null): boolean => toolName === 'request_user_input';

/** The questions in a tool input; ones without text are left out. */
export function parseQuestions(input: any): AgentQuestion[] {
  const list = Array.isArray(input?.questions) ? input.questions : [];
  return list.flatMap((q: any): AgentQuestion[] => {
    const question = nonEmpty(q?.question);
    if (!question) return [];
    const options = (Array.isArray(q.options) ? q.options : []).flatMap((o: any): QuestionOption[] =>
      typeof o?.label === 'string' ? [{ label: o.label, description: nonEmpty(o.description), preview: nonEmpty(o.preview) }] : []);
    return [{ question, header: nonEmpty(q.header), options, multiSelect: q.multiSelect === true || q.selection?.mode === 'multiple' }];
  });
}

/** The first question waiting in a chat: the sheet asks one request at a time. */
export const pendingQuestion = (permissions?: PendingPermission[] | null): PendingPermission | null =>
  (permissions || []).find(item => isQuestionTool(item.toolName) && parseQuestions(item.input).length > 0) || null;

/** What the transcript footer still shows as cards: neither the plan, which
 * has its own card, nor questions, which the sheet asks. */
export const footerPermissions = (permissions?: PendingPermission[] | null): PendingPermission[] =>
  (permissions || []).filter(item => !isExitPlanMode(item.toolName) && !isQuestionTool(item.toolName));

/** One answer as the tool takes it: the chosen labels, then anything typed,
 * joined by ", ". null when nothing was chosen or typed. */
export function questionAnswer(chosen: string[] = [], other = ''): string | null {
  const typed = other.trim();
  const parts = typed ? [...chosen, typed] : chosen;
  return parts.length ? parts.join(', ') : null;
}

export type QuestionSheetState = {
  index: number;
  chosen: Record<string, string[]>;
  other: Record<string, string>;
};

export const initialSheet = (): QuestionSheetState => ({ index: 0, chosen: {}, other: {} });

/** Question text → answer, for every question with one. */
export function buildAnswers(questions: AgentQuestion[], state: QuestionSheetState): Record<string, string> {
  return Object.fromEntries(questions.flatMap(q => {
    const answer = questionAnswer(state.chosen[q.question], state.other[q.question]);
    return answer ? [[q.question, answer]] : [];
  }));
}

export const isAnswered = (q: AgentQuestion, state: QuestionSheetState): boolean =>
  questionAnswer(state.chosen[q.question], state.other[q.question]) !== null;

/** 1-based numbers of the questions still without an answer. */
export const openQuestions = (questions: AgentQuestion[], state: QuestionSheetState): number[] =>
  questions.flatMap((q, i) => isAnswered(q, state) ? [] : [i + 1]);

/** Picks an option. One answer: it replaces the pick and clears typed text.
 * Several: it toggles, kept in the order they're offered. */
export function pickOption(questions: AgentQuestion[], state: QuestionSheetState, label: string): QuestionSheetState {
  const q = questions[state.index];
  if (!q) return state;
  if (!q.multiSelect) return { ...state, chosen: { ...state.chosen, [q.question]: [label] }, other: { ...state.other, [q.question]: '' } };
  const previous = state.chosen[q.question] || [];
  const toggled = previous.includes(label) ? previous.filter(item => item !== label) : [...previous, label];
  const ordered = q.options.map(o => o.label).filter(item => toggled.includes(item));
  return { ...state, chosen: { ...state.chosen, [q.question]: ordered } };
}

/** "Something else": typing in a one-answer question stands in for the option. */
export function typeOther(questions: AgentQuestion[], state: QuestionSheetState, text: string, toolName?: string): QuestionSheetState {
  const q = questions[state.index];
  if (!q) return state;
  const value = answersEveryQuestion(toolName) ? text.slice(0, 500) : text;
  const chosen = !q.multiSelect && value ? { ...state.chosen, [q.question]: [] } : state.chosen;
  return { ...state, chosen, other: { ...state.other, [q.question]: value } };
}

export const goTo = (questions: AgentQuestion[], state: QuestionSheetState, index: number): QuestionSheetState =>
  index >= 0 && index < questions.length ? { ...state, index } : state;

export const isLast = (questions: AgentQuestion[], state: QuestionSheetState): boolean => state.index >= questions.length - 1;

/** Whether a one-answer pick should move on by itself: on any question but the last. */
export const advancesOnPick = (questions: AgentQuestion[], state: QuestionSheetState): boolean =>
  !questions[state.index]?.multiSelect && !isLast(questions, state);

const list = (numbers: number[]) => numbers.length === 1 ? `${numbers[0]}`
  : `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;

/** Why Send can't be tapped yet, in a sentence; null when it can. */
export function sendBlocker(questions: AgentQuestion[], state: QuestionSheetState, toolName?: string): string | null {
  const open = openQuestions(questions, state);
  if (answersEveryQuestion(toolName)) {
    return open.length ? `Answer ${open.length === 1 ? 'question' : 'questions'} ${list(open)} to send` : null;
  }
  return open.length === questions.length ? (questions.length === 1 ? 'Choose or type an answer to send' : 'Answer at least one question to send') : null;
}

export type SheetAction = { kind: 'next' | 'send'; label: string; enabled: boolean; reason: string | null };

/** The footer's one button: Next on every question but the last, then Send. */
export function sheetAction(questions: AgentQuestion[], state: QuestionSheetState, toolName?: string): SheetAction {
  if (!isLast(questions, state)) {
    const q = questions[state.index];
    return { kind: 'next', label: 'Next', enabled: !!q && isAnswered(q, state), reason: null };
  }
  const reason = sendBlocker(questions, state, toolName);
  return { kind: 'send', label: questions.length === 1 ? 'Send answer' : 'Send answers', enabled: reason === null, reason };
}

export const askingLine = (agent: string, count: number): string =>
  `${agent} is asking ${count === 1 ? 'a question' : `${count} questions`}`;

export const announcement = (agent: string, questions: AgentQuestion[], index: number): string => {
  const q = questions[index];
  if (!q) return '';
  return `${agent} asks: ${q.question}${questions.length > 1 ? `, ${index + 1} of ${questions.length}` : ''}`;
};

/** Said in the transcript when the sheet goes away without the phone sending:
 * the Mac took the answer (its result reads back, or the agent carries on),
 * or the turn ended. */
export const resolvedElsewhereLine = (chatStatus: string | null | undefined, answeredInTranscript: boolean): string =>
  answeredInTranscript || chatStatus === 'running' || chatStatus === 'waitingInput' ? 'Answered on the Mac' : 'The agent stopped asking';

/** Whether a question tool row asks the same questions as a request. */
export const sameQuestions = (a: any, b: any): boolean => {
  const left = parseQuestions(a).map(q => q.question);
  const right = parseQuestions(b).map(q => q.question);
  return left.length > 0 && left.length === right.length && left.every((q, i) => q === right[i]);
};

/** The answers in the tool's result, which reads `Your questions have been
 * answered: "Q"="A", "Q2"="B". You can now continue…`. Empty otherwise. */
export function answersFromResult(output?: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!output) return out;
  const unescape = (text: string) => text.replace(/\\(.)/g, '$1');
  for (const match of output.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)) out[unescape(match[1])] = unescape(match[2]);
  return out;
}

export type ReadBack = { question: string; answer: string | null; skipped: boolean };

/** Each question on the "Asked" row with what was said, read back from the
 * tool's result; `extra` is a result that doesn't read as answers. */
export function readBack(input: any, result?: string | null, settled = false): { rows: ReadBack[]; extra: string | null } {
  const answers = answersFromResult(result);
  const rows = parseQuestions(input).map(q => ({
    question: q.question,
    answer: answers[q.question] ?? null,
    skipped: settled && !result?.trim(),
  }));
  const extra = settled && !Object.keys(answers).length && result?.trim() ? result.trim() : null;
  return { rows, extra };
}
