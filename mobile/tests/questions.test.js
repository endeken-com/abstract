const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');

const transpile = (module, path) => {
  const source = fs.readFileSync(path, 'utf8');
  const js = ts.transpileModule(source, { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  module._compile(js, path);
};
require.extensions['.ts'] = transpile;
require.extensions['.tsx'] = transpile;
// Native modules stand in by their element names, so the sheet renders to a plain element tree.
const stubs = {
  'react-native': {
    Pressable: 'Pressable', Text: 'Text', View: 'View', ScrollView: 'ScrollView', TextInput: 'TextInput',
    StyleSheet: { create: styles => styles, hairlineWidth: 0.5 }, Platform: { OS: 'ios' },
    Animated: { View: 'Animated.View' }, Easing: {}, PanResponder: {}, BackHandler: {}, AccessibilityInfo: {}, Alert: {},
  },
  'expo-symbols': { SymbolView: 'SymbolView' },
  'expo-haptics': { selectionAsync: async () => {}, impactAsync: async () => {}, ImpactFeedbackStyle: {} },
  './Brand': { BrandLoadingIndicator: 'BrandLoadingIndicator' },
  '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async () => null, setItem: async () => {} } },
};
const load = Module._load;
Module._load = function (request, ...rest) { return stubs[request] || load.call(this, request, ...rest); };

const q = require('../src/questions.ts');
const { QuestionSheetBody, QuestionBar, QuestionReadBack } = require('../src/QuestionSheet.tsx');

// Made-up questions in Claude's AskUserQuestion shape.
const input = {
  questions: [
    { question: 'Which settings should sync?', header: 'Scope', multiSelect: true, options: [{ label: 'Theme', description: '' }, { label: 'Shortcuts' }, { label: 'Agent defaults' }] },
    { question: 'Which change wins?', header: 'Conflicts', multiSelect: false, options: [
      { label: 'The latest', description: 'Whichever device saved last.', preview: '{ "savedAt": "09:14" }' },
      { label: 'Ask each time', description: 'Nothing is lost.' }] },
    { question: 'Where should they live?', header: '', options: [{ label: 'iCloud' }, { label: 'A file' }] },
    { header: 'No text', options: [] },
  ],
};
const questions = q.parseQuestions(input);
const at = (index, fields = {}) => ({ ...q.initialSheet(), index, ...fields });

test('questions parse as on the Mac: text required, empty header and description dropped, Codex selection mode read', () => {
  assert.equal(questions.length, 3);
  assert.deepEqual(questions[0], { question: 'Which settings should sync?', header: 'Scope', multiSelect: true,
    options: [{ label: 'Theme', description: undefined, preview: undefined }, { label: 'Shortcuts', description: undefined, preview: undefined }, { label: 'Agent defaults', description: undefined, preview: undefined }] });
  assert.equal(questions[1].options[0].preview, '{ "savedAt": "09:14" }');
  assert.equal(questions[2].header, undefined);
  const codex = q.parseQuestions({ questions: [{ id: 't', question: 'Which targets?', selection: { mode: 'multiple' }, options: [{ label: 'Mac' }] }] });
  assert.equal(codex[0].multiSelect, true);
  assert.deepEqual(q.parseQuestions(null), []);
});

test('one answer joins the chosen labels and the typed text like the SDK, or is nothing', () => {
  assert.equal(q.questionAnswer(['Theme', 'Shortcuts']), 'Theme, Shortcuts');
  assert.equal(q.questionAnswer(['iCloud'], '  but only on Wi-Fi  '), 'iCloud, but only on Wi-Fi');
  assert.equal(q.questionAnswer([], 'Keep them local'), 'Keep them local');
  assert.equal(q.questionAnswer([], '   '), null);
  assert.equal(q.questionAnswer(), null);
});

test('answers cover single, multiple and something else, and leave out what was not answered', () => {
  let state = q.initialSheet();
  state = q.pickOption(questions, state, 'Agent defaults');
  state = q.pickOption(questions, state, 'Theme');
  state = q.goTo(questions, state, 1);
  state = q.pickOption(questions, state, 'Ask each time');
  assert.deepEqual(q.buildAnswers(questions, state), { 'Which settings should sync?': 'Theme, Agent defaults', 'Which change wins?': 'Ask each time' });
  state = q.goTo(questions, state, 2);
  state = q.typeOther(questions, state, 'Keep them local for now');
  assert.equal(q.buildAnswers(questions, state)['Where should they live?'], 'Keep them local for now');
  assert.deepEqual(q.buildAnswers(questions, q.initialSheet()), {});
});

test('several choices toggle in the order offered; one choice replaces and clears typed text, and typing clears the pick', () => {
  let state = q.pickOption(questions, q.initialSheet(), 'Shortcuts');
  state = q.pickOption(questions, state, 'Theme');
  assert.deepEqual(state.chosen['Which settings should sync?'], ['Theme', 'Shortcuts']);
  state = q.pickOption(questions, state, 'Theme');
  assert.deepEqual(state.chosen['Which settings should sync?'], ['Shortcuts']);
  // Typed text sits beside picks in a several-choice question.
  state = q.typeOther(questions, state, 'Fonts');
  assert.deepEqual(state.chosen['Which settings should sync?'], ['Shortcuts']);

  let single = q.typeOther(questions, at(1), 'Neither');
  single = q.pickOption(questions, single, 'The latest');
  assert.deepEqual(single.chosen['Which change wins?'], ['The latest']);
  assert.equal(single.other['Which change wins?'], '');
  single = q.typeOther(questions, single, 'The Mac');
  assert.deepEqual(single.chosen['Which change wins?'], []);
});

test('Codex keeps typed answers to 500 characters', () => {
  const state = q.typeOther(questions, at(2), 'x'.repeat(600), 'request_user_input');
  assert.equal(state.other['Where should they live?'].length, 500);
  assert.equal(q.typeOther(questions, at(2), 'x'.repeat(600), 'AskUserQuestion').other['Where should they live?'].length, 600);
});

test('a one-answer pick moves on by itself on every question but the last; several choices never do', () => {
  assert.equal(q.advancesOnPick(questions, at(0)), false);
  assert.equal(q.advancesOnPick(questions, at(1)), true);
  assert.equal(q.advancesOnPick(questions, at(2)), false);
  assert.deepEqual(q.goTo(questions, at(2), 3), at(2));
  assert.deepEqual(q.goTo(questions, at(0), -1), at(0));
});

test('the footer reads Next until the last question, then Send answers, enabled once anything is answered', () => {
  assert.deepEqual(q.sheetAction(questions, at(0)), { kind: 'next', label: 'Next', enabled: false, reason: null });
  assert.equal(q.sheetAction(questions, q.pickOption(questions, at(0), 'Theme')).enabled, true);
  assert.equal(q.sheetAction(questions, q.typeOther(questions, at(0), 'Fonts')).enabled, true);
  assert.deepEqual(q.sheetAction(questions, at(2)), { kind: 'send', label: 'Send answers', enabled: false, reason: 'Answer at least one question to send' });
  // Claude takes whatever was answered.
  const some = q.pickOption(questions, at(0), 'Theme');
  assert.deepEqual(q.sheetAction(questions, q.goTo(questions, some, 2)), { kind: 'send', label: 'Send answers', enabled: true, reason: null });
  const one = q.parseQuestions({ questions: [input.questions[2]] });
  assert.equal(q.sheetAction(one, q.initialSheet()).label, 'Send answer');
  assert.equal(q.sheetAction(one, q.initialSheet()).reason, 'Choose or type an answer to send');
});

test('Codex needs every question answered, and says which are still open', () => {
  const some = q.goTo(questions, q.pickOption(questions, at(0), 'Theme'), 2);
  assert.deepEqual(q.openQuestions(questions, some), [2, 3]);
  assert.deepEqual(q.sheetAction(questions, some, 'request_user_input'), { kind: 'send', label: 'Send answers', enabled: false, reason: 'Answer questions 2 and 3 to send' });
  const almost = q.pickOption(questions, q.goTo(questions, q.pickOption(questions, q.goTo(questions, some, 1), 'Ask each time'), 2), 'iCloud');
  assert.equal(q.sheetAction(questions, almost, 'request_user_input').enabled, true);
  const missingOne = q.goTo(questions, q.pickOption(questions, q.goTo(questions, some, 2), 'iCloud'), 2);
  assert.equal(q.sendBlocker(questions, missingOne, 'request_user_input'), 'Answer question 2 to send');
});

test('the first waiting question is the one asked; the footer keeps permissions and drops questions and the plan', () => {
  const pending = [
    { requestId: 'p', toolName: 'Bash', input: { command: 'ls' } },
    { requestId: 'empty', toolName: 'AskUserQuestion', input: { questions: [] } },
    { requestId: 'a', toolName: 'AskUserQuestion', input },
    { requestId: 'c', toolName: 'request_user_input', input },
    { requestId: 'plan', toolName: 'ExitPlanMode', input: { plan: 'x' } },
  ];
  assert.equal(q.pendingQuestion(pending).requestId, 'a');
  assert.equal(q.pendingQuestion([pending[0]]), null);
  assert.deepEqual(q.footerPermissions(pending).map(item => item.requestId), ['p']);
});

test('the transcript footer renders permission cards from footerPermissions only, so questions never show there', () => {
  const source = fs.readFileSync(require.resolve('../src/ChatWorkspace.tsx'), 'utf8');
  const footer = source.slice(source.indexOf('const transcriptFooter = useMemo('), source.indexOf('const loadEarlier'));
  assert.match(footer, /footerPermissions\(pendingPermissions\)\.map\(request => <PermissionCard /);
  assert.doesNotMatch(footer, /nonPlanPermissions|AskUserQuestion|request_user_input/);
  // And the card has no question variant left.
  const card = source.slice(source.indexOf('function PermissionCard('), source.indexOf('function PlanCard('));
  assert.doesNotMatch(card, /questions|Send answers|Alert\.alert\('Answer every question/);
});

test('answers read back from the tool result, with Skipped when the result is empty', () => {
  const output = 'Your questions have been answered: "Which settings should sync?"="Theme, Agent defaults", "Which change wins?"="The \\"latest\\"". You can now continue with these answers in mind.';
  assert.deepEqual(q.answersFromResult(output), { 'Which settings should sync?': 'Theme, Agent defaults', 'Which change wins?': 'The "latest"' });
  assert.deepEqual(q.answersFromResult('Denied by user'), {});
  const read = q.readBack(input, output, true);
  assert.deepEqual(read.rows.map(row => row.answer), ['Theme, Agent defaults', 'The "latest"', null]);
  assert.equal(read.extra, null);
  assert.deepEqual(q.readBack(input, '', true).rows.map(row => row.skipped), [true, true, true]);
  assert.equal(q.readBack(input, 'The user declined to answer.', true).extra, 'The user declined to answer.');
});

test('a question gone without the phone says who took it', () => {
  assert.equal(q.resolvedElsewhereLine('running', false), 'Answered on the Mac');
  assert.equal(q.resolvedElsewhereLine('idle', true), 'Answered on the Mac');
  assert.equal(q.resolvedElsewhereLine('idle', false), 'The agent stopped asking');
  assert.equal(q.sameQuestions(input, { questions: input.questions.slice(0, 3) }), true);
  assert.equal(q.sameQuestions(input, { questions: input.questions.slice(0, 2) }), false);
});

test('the collapsed bar and the announcement name the agent and the count', () => {
  assert.equal(q.askingLine('Claude', 3), 'Claude is asking 3 questions');
  assert.equal(q.askingLine('Codex', 1), 'Codex is asking a question');
  assert.equal(q.announcement('Claude', questions, 0), 'Claude asks: Which settings should sync?, 1 of 3');
  const bar = QuestionBar({ agent: 'Claude', count: 3, onExpand: () => {} });
  assert.equal(bar.props.accessibilityLabel, 'Claude is asking 3 questions. Answer');
});

// Walks a rendered element tree.
function all(node, match, out = []) {
  if (Array.isArray(node)) { node.forEach(child => all(child, match, out)); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (match(node)) out.push(node);
  all(node.props.children, match, out);
  return out;
}
const textOf = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : '';
const body = (fields = {}) => QuestionSheetBody({ questions, state: q.initialSheet(), toolName: 'AskUserQuestion', online: true, sending: false, error: null, otherOpen: false,
  maxHeight: 500, bottomPadding: 10, onPick: () => {}, onOpenOther: () => {}, onType: () => {}, onGo: () => {}, onSkipAll: () => {}, onAction: () => {}, ...fields });
const button = (tree, label) => all(tree, n => n.type === 'Pressable' && n.props.accessibilityLabel === label)[0];

test('the sheet shows the header, the question, "1 of 3", and options as checkboxes or radio buttons with their state', () => {
  const picked = q.pickOption(questions, q.initialSheet(), 'Shortcuts');
  const tree = body({ state: picked });
  const texts = all(tree, n => n.type === 'Text').map(textOf);
  assert.ok(texts.includes('SCOPE'));
  assert.ok(texts.includes('Which settings should sync?'));
  assert.ok(texts.includes('1 of 3'));
  const rows = all(tree, n => n.props.accessibilityRole === 'checkbox');
  assert.deepEqual(rows.map(row => [row.props.accessibilityLabel, row.props.accessibilityState.checked]), [['Theme', false], ['Shortcuts', true], ['Agent defaults', false]]);
  assert.ok(button(tree, 'Previous question').props.disabled);
  assert.ok(button(tree, 'Skip all questions'));
  assert.ok(button(tree, 'Something else'));
  assert.equal(button(tree, 'Next').props.disabled, false);

  const second = body({ state: q.pickOption(questions, at(1), 'The latest') });
  const radios = all(second, n => n.props.accessibilityRole === 'radio');
  assert.deepEqual(radios.map(row => row.props.accessibilityState.checked), [true, false]);
  assert.equal(radios[0].props.accessibilityLabel, 'The latest. Whichever device saved last.');
  // A picked option with a preview shows it, in the code face.
  const preview = all(second, n => n.type === 'Text' && textOf(n) === '{ "savedAt": "09:14" }');
  assert.equal(preview.length, 1);
});

test('Something else opens a field in place; typed text keeps it open', () => {
  const open = body({ state: at(2), otherOpen: true });
  const field = all(open, n => n.type === 'TextInput')[0];
  assert.equal(field.props.accessibilityLabel, 'Something else');
  assert.equal(field.props.multiline, true);
  const typed = body({ state: q.typeOther(questions, at(2), 'Keep them local') });
  assert.equal(all(typed, n => n.type === 'TextInput')[0].props.value, 'Keep them local');
});

test('sending, failure, offline and Codex states show in the footer', () => {
  const ready = q.goTo(questions, q.pickOption(questions, at(0), 'Theme'), 2);
  const sending = body({ state: ready, sending: true });
  assert.equal(button(sending, 'Sending…').props.accessibilityState.busy, true);
  assert.equal(all(sending, n => n.type === 'BrandLoadingIndicator').length, 1);
  assert.ok(all(sending, n => n.props.accessibilityRole === 'checkbox' || n.props.accessibilityRole === 'radio').every(row => row.props.disabled));

  const failed = body({ state: ready, error: "Your answers didn't reach the Mac. Timed out" });
  assert.equal(button(failed, 'Try again').props.disabled, false);
  assert.ok(all(failed, n => n.type === 'Text').map(textOf).includes("Your answers didn't reach the Mac. Timed out"));

  const offline = body({ state: ready, online: false });
  assert.equal(button(offline, 'Send answers').props.disabled, true);
  assert.ok(all(offline, n => n.type === 'Text').map(textOf).includes("Your Mac is offline. Answers send when it's back."));

  const codex = body({ state: ready, toolName: 'request_user_input' });
  assert.equal(button(codex, 'Send answers').props.disabled, true);
  assert.ok(all(codex, n => n.type === 'Text').map(textOf).includes('Answer questions 2 and 3 to send'));
});

test('the Asked row lists each question with its answer once settled', () => {
  const output = 'Your questions have been answered: "Which settings should sync?"="Theme". You can now continue.';
  assert.equal(QuestionReadBack({ input, result: output, settled: false }), null);
  const tree = QuestionReadBack({ input, result: output, settled: true });
  const texts = all(tree, n => n.type === 'Text').map(textOf);
  assert.deepEqual(texts.slice(0, 2), ['Which settings should sync?', 'Theme']);
  assert.ok(all(QuestionReadBack({ input, result: '', settled: true }), n => n.type === 'Text').map(textOf).includes('Skipped'));
});

test('at large text the question scrolls with its options; otherwise it stays in the fixed header', () => {
  const inScroll = tree => all(all(tree, n => n.type === 'ScrollView')[0], n => n.props.accessibilityRole === 'header').length;
  assert.equal(inScroll(body()), 0);
  assert.equal(inScroll(body({ questionScrolls: true })), 1);
});
