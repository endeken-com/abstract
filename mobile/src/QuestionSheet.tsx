import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Animated, BackHandler, Easing, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import * as Haptics from 'expo-haptics';
import { BrandLoadingIndicator } from './Brand';
import { palette, themedStyles } from './theme';
import type { PendingPermission } from './types';
import {
  advancesOnPick, announcement, answersEveryQuestion, askingLine, buildAnswers, goTo, initialSheet, parseQuestions, pickOption,
  readBack, sheetAction, typeOther, type AgentQuestion, type QuestionSheetState,
} from './questions';

// The agent's questions, docked in the reply box's place (ABS-226). One
// question at a time, as on the Mac; sending is always a deliberate tap.

const androidNames: Record<string, string> = {
  'chevron.left': 'chevron_left', 'chevron.right': 'chevron_right', 'chevron.up': 'keyboard_arrow_up', xmark: 'close',
  checkmark: 'check', pencil: 'edit', 'questionmark.bubble': 'help', 'wifi.slash': 'wifi_off', 'exclamationmark.circle.fill': 'error',
};
function Glyph({ name, size = 14, color }: { name: string; size?: number; color: string }) {
  return <SymbolView name={{ ios: name, android: androidNames[name] || name, web: androidNames[name] || name } as any} size={size} tintColor={color} style={{ width: size, height: size }} />;
}

export type QuestionSheetBodyProps = {
  questions: AgentQuestion[];
  state: QuestionSheetState;
  toolName: string;
  online: boolean;
  sending: boolean;
  error: string | null;
  otherOpen: boolean;
  maxHeight: number;
  bottomPadding: number;
  /** At large text sizes the question scrolls with its options, so they stay reachable. */
  questionScrolls?: boolean;
  onPick: (label: string) => void;
  onOpenOther: () => void;
  onType: (text: string) => void;
  onGo: (index: number) => void;
  onSkipAll: () => void;
  onAction: () => void;
  onCollapse?: () => void;
  dragHandlers?: object;
  scrollRef?: React.Ref<ScrollView>;
  onOtherFocus?: () => void;
};

/** The sheet itself, drawn from its state: no hooks, so a test can render it. */
export function QuestionSheetBody(p: QuestionSheetBodyProps) {
  const q = p.questions[p.state.index];
  if (!q) return null;
  const count = p.questions.length;
  const chosen = p.state.chosen[q.question] || [];
  const typed = p.state.other[q.question] || '';
  const action = sheetAction(p.questions, p.state, p.toolName);
  const canAct = action.enabled && !p.sending && (action.kind === 'next' || p.online);
  const label = p.sending ? 'Sending…' : p.error && action.kind === 'send' ? 'Try again' : action.label;
  // One line above the button says why it waits: a failure, the Mac being away, or what's unanswered.
  const status = p.error ? { text: p.error, tone: 'error' as const }
    : action.kind === 'send' && !p.online ? { text: "Your Mac is offline. Answers send when it's back.", tone: 'offline' as const }
    : action.reason ? { text: action.reason, tone: 'hint' as const } : null;
  const showOther = p.otherOpen || !!typed;
  const question = <Text selectable accessibilityRole="header" style={q$.question}>{q.question}</Text>;
  return <View onAccessibilityEscape={p.onCollapse} style={[q$.sheet, { maxHeight: p.maxHeight, paddingBottom: p.bottomPadding }]}>
    <View {...(p.dragHandlers || {})} style={q$.top}>
      <View style={q$.grabberTarget} accessible accessibilityRole="button" accessibilityLabel="Put the questions away" accessibilityHint="Nothing is skipped; answer them from the bar above the reply box" onAccessibilityTap={p.onCollapse}><View style={q$.grabber} /></View>
      <View style={q$.header}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={q$.caps}>{q.header ? q.header.toUpperCase() : ''}</Text>
        {count > 1 && <View style={q$.stepper}>
          <Pressable accessibilityRole="button" accessibilityLabel="Previous question" accessibilityState={{ disabled: p.state.index === 0 }} disabled={p.state.index === 0} onPress={() => p.onGo(p.state.index - 1)} hitSlop={4} style={({ pressed }) => [q$.iconButton, p.state.index === 0 && q$.dim, pressed && q$.pressed]}><Glyph name="chevron.left" size={13} color={palette.textSecondary} /></Pressable>
          <Text maxFontSizeMultiplier={1.4} accessibilityLabel={`Question ${p.state.index + 1} of ${count}`} style={q$.count}>{p.state.index + 1} of {count}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Next question" accessibilityState={{ disabled: p.state.index === count - 1 }} disabled={p.state.index === count - 1} onPress={() => p.onGo(p.state.index + 1)} hitSlop={4} style={({ pressed }) => [q$.iconButton, p.state.index === count - 1 && q$.dim, pressed && q$.pressed]}><Glyph name="chevron.right" size={13} color={palette.textSecondary} /></Pressable>
        </View>}
        <Pressable accessibilityRole="button" accessibilityLabel={count > 1 ? 'Skip all questions' : 'Skip the question'} accessibilityHint="The agent carries on without your answers" disabled={p.sending} onPress={p.onSkipAll} hitSlop={4} style={({ pressed }) => [q$.iconButton, pressed && q$.pressed]}><Glyph name="xmark" size={14} color={palette.textSecondary} /></Pressable>
      </View>
      {!p.questionScrolls && question}
    </View>
    <ScrollView ref={p.scrollRef} style={q$.options} contentContainerStyle={q$.optionsContent} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={!!p.questionScrolls}>
      {p.questionScrolls && <View style={q$.scrolledQuestion}>{question}</View>}
      {q.options.map((option, i) => {
        const selected = chosen.includes(option.label);
        return <View key={option.label}>
          <Pressable accessibilityRole={q.multiSelect ? 'checkbox' : 'radio'} accessibilityState={{ checked: selected, disabled: p.sending }}
            accessibilityLabel={option.description ? `${option.label}. ${option.description}` : option.label}
            disabled={p.sending} onPress={() => p.onPick(option.label)}
            style={({ pressed }) => [q$.row, selected && q$.rowSelected, pressed && !selected && q$.rowPressed]}>
            <View style={[q$.mark, selected && !q.multiSelect && q$.markOn]}>
              {selected && !q.multiSelect ? <Glyph name="checkmark" size={11} color={palette.onAccent} /> : <Text maxFontSizeMultiplier={1.4} style={q$.number}>{i + 1}</Text>}
            </View>
            <View style={q$.rowText}>
              <Text style={q$.label}>{option.label}</Text>
              {!!option.description && <Text numberOfLines={3} style={q$.description}>{option.description}</Text>}
            </View>
            {q.multiSelect && <View style={[q$.checkbox, selected && q$.checkboxOn]}>{selected && <Glyph name="checkmark" size={12} color={palette.onAccent} />}</View>}
          </Pressable>
          {selected && !!option.preview && <ScrollView horizontal style={q$.preview} contentContainerStyle={q$.previewContent} showsHorizontalScrollIndicator={false}><Text selectable style={q$.previewText}>{option.preview}</Text></ScrollView>}
        </View>;
      })}
      {showOther
        ? <View style={q$.otherOpen}>
          <View style={q$.otherHeading}><View style={[q$.mark, !!typed.trim() && !q.multiSelect && q$.markOn]}><Glyph name="pencil" size={11} color={typed.trim() && !q.multiSelect ? palette.onAccent : palette.textSecondary} /></View><Text style={q$.otherLabel}>Something else</Text></View>
          <TextInput accessibilityLabel="Something else" value={typed} editable={!p.sending} autoFocus={p.otherOpen && !typed} onChangeText={p.onType} onFocus={p.onOtherFocus}
            multiline placeholder="Say it in your own words" placeholderTextColor={palette.textTertiary} maxLength={answersEveryQuestion(p.toolName) ? 500 : undefined}
            textAlignVertical="top" style={q$.otherInput} />
        </View>
        : <Pressable accessibilityRole="button" accessibilityLabel="Something else" accessibilityHint="Opens a field to answer in your own words" disabled={p.sending} onPress={p.onOpenOther} style={({ pressed }) => [q$.row, pressed && q$.rowPressed]}>
          <View style={q$.mark}><Glyph name="pencil" size={11} color={palette.textSecondary} /></View>
          <View style={q$.rowText}><Text style={[q$.label, { color: palette.textSecondary }]}>Something else…</Text></View>
        </Pressable>}
    </ScrollView>
    <View style={q$.footer}>
      {status && <View accessible accessibilityLiveRegion="polite" accessibilityRole={status.tone === 'error' ? 'alert' : undefined} style={q$.statusRow}>
        {status.tone !== 'hint' && <Glyph name={status.tone === 'error' ? 'exclamationmark.circle.fill' : 'wifi.slash'} size={13} color={status.tone === 'error' ? palette.removed : palette.textSecondary} />}
        <Text style={[q$.status, status.tone === 'error' && { color: palette.removed }]}>{status.text}</Text>
      </View>}
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !canAct, busy: p.sending }} disabled={!canAct} onPress={p.onAction}
        style={({ pressed }) => [q$.primary, !canAct && q$.primaryDisabled, pressed && q$.pressed]}>
        {p.sending && <BrandLoadingIndicator size={14} color={palette.textSecondary} decorative />}
        <Text maxFontSizeMultiplier={1.4} style={[q$.primaryLabel, !canAct && q$.primaryLabelDisabled]}>{label}</Text>
      </Pressable>
    </View>
  </View>;
}

/** The sheet put away: one line above the composer that brings it back. */
export function QuestionBar({ agent, count, onExpand }: { agent: string; count: number; onExpand: () => void }) {
  const line = askingLine(agent, count);
  return <Pressable accessibilityRole="button" accessibilityLabel={`${line}. Answer`} accessibilityHint="Opens the questions" onPress={() => { Haptics.selectionAsync().catch(() => {}); onExpand(); }}
    style={({ pressed }) => [q$.bar, pressed && q$.pressed]}>
    <Glyph name="questionmark.bubble" size={15} color={palette.text} />
    <Text numberOfLines={3} style={q$.barText}>{line}</Text>
    <Text maxFontSizeMultiplier={1.4} style={q$.barAction}>Answer</Text>
    <Glyph name="chevron.up" size={11} color={palette.text} />
  </Pressable>;
}

/** The questions on the "Asked" row, each with what was said (QuestionAnswers on the Mac). */
export function QuestionReadBack({ input, result, settled }: { input: any; result?: string | null; settled: boolean }) {
  const { rows, extra } = readBack(input, result, settled);
  if (!settled || !rows.length) return null;
  return <View style={q$.readBack}>
    {rows.map(row => <View key={row.question} style={q$.readBackItem}>
      <Text selectable style={q$.readBackQuestion}>{row.question}</Text>
      {row.answer !== null ? <Text selectable style={q$.readBackAnswer}>{row.answer}</Text> : row.skipped ? <Text style={q$.readBackSkipped}>Skipped</Text> : null}
    </View>)}
    {!!extra && <Text selectable style={q$.readBackAnswer}>{extra}</Text>}
  </View>;
}

export type QuestionSheetProps = {
  request: PendingPermission;
  agent: string;
  online: boolean;
  collapsed: boolean;
  maxHeight: number;
  bottomPadding: number;
  largeText?: boolean;
  reduceMotion: boolean;
  onCollapse: () => void;
  onExpand: () => void;
  onSend: (answers: Record<string, string>) => Promise<unknown>;
  onSkipAll: () => Promise<unknown>;
};

/** Owns the answers while the request is open, whether the sheet is up or put away. */
export function QuestionSheet(props: QuestionSheetProps) {
  const { request, agent, collapsed, reduceMotion } = props;
  const questions = useMemo(() => parseQuestions(request.input), [request.input]);
  const [state, setState] = useState<QuestionSheetState>(initialSheet);
  const [otherOpen, setOtherOpen] = useState<Record<string, boolean>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scroll = useRef<ScrollView>(null);
  const travel = useRef(new Animated.Value(reduceMotion ? 0 : 320)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const current = useRef(props);
  current.current = props;

  // Rises from the bottom, or fades in with Reduce Motion.
  useEffect(() => {
    if (collapsed) return;
    travel.setValue(reduceMotion ? 0 : 320);
    opacity.setValue(0);
    Animated.parallel([
      Animated.timing(travel, { toValue: 0, duration: reduceMotion ? 0 : 280, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 1, duration: reduceMotion ? 200 : 160, useNativeDriver: true }),
    ]).start();
  }, [collapsed]);
  useEffect(() => () => { if (advanceTimer.current) clearTimeout(advanceTimer.current); }, []);
  // VoiceOver and TalkBack hear who asks what, and where in the set.
  useEffect(() => {
    if (!collapsed) AccessibilityInfo.announceForAccessibility(announcement(agent, questions, state.index));
  }, [collapsed, state.index, request.requestId]);
  // Android Back puts the sheet away; it never skips.
  useEffect(() => {
    if (collapsed || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { current.current.onCollapse(); return true; });
    return () => subscription.remove();
  }, [collapsed]);

  const collapse = () => {
    const finish = () => current.current.onCollapse();
    if (reduceMotion) Animated.timing(opacity, { toValue: 0, duration: 150, useNativeDriver: true }).start(finish);
    else Animated.timing(travel, { toValue: 420, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(finish);
  };
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx) * 1.3,
    onPanResponderMove: (_, g) => { if (!current.current.reduceMotion) travel.setValue(Math.max(0, g.dy)); },
    onPanResponderRelease: (_, g) => {
      if (g.dy > 70 || g.vy > 0.9) { Haptics.selectionAsync().catch(() => {}); collapse(); }
      else Animated.spring(travel, { toValue: 0, useNativeDriver: true, bounciness: 0, speed: 18 }).start();
    },
    onPanResponderTerminate: () => Animated.spring(travel, { toValue: 0, useNativeDriver: true, bounciness: 0, speed: 18 }).start(),
  }), []);

  const update = (next: QuestionSheetState) => { setState(next); setError(null); };
  const go = (index: number) => {
    if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
    update(goTo(questions, state, index));
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const pick = (label: string) => {
    Haptics.selectionAsync().catch(() => {});
    const next = pickOption(questions, state, label);
    update(next);
    const q = questions[state.index];
    if (q && !q.multiSelect) setOtherOpen(open => ({ ...open, [q.question]: false }));
    // One answer moves on after a beat, so the mark is seen; the last one waits for Send.
    if (advancesOnPick(questions, state)) {
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
      const from = state.index;
      advanceTimer.current = setTimeout(() => {
        advanceTimer.current = null;
        setState(latest => latest.index === from ? goTo(questions, latest, from + 1) : latest);
        scroll.current?.scrollTo({ y: 0, animated: false });
      }, 320);
    }
  };
  const send = async () => {
    const answers = buildAnswers(questions, state);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSending(true);
    setError(null);
    try { await current.current.onSend(answers); }
    catch (e: any) { setError(`Your answers didn't reach the Mac. ${String(e?.message || e).replace(/^Error: /, '')}`); setSending(false); }
  };
  const skipAll = () => Alert.alert(questions.length > 1 ? 'Skip all questions?' : 'Skip the question?', 'The agent carries on without your answers.', [
    { text: 'Cancel', style: 'cancel' },
    { text: questions.length > 1 ? 'Skip all' : 'Skip', style: 'destructive', onPress: () => {
      setSending(true);
      current.current.onSkipAll().catch((e: any) => { setError(`Couldn't skip. ${String(e?.message || e).replace(/^Error: /, '')}`); setSending(false); });
    } },
  ]);
  const action = () => {
    const kind = sheetAction(questions, state, request.toolName).kind;
    if (kind === 'next') go(state.index + 1); else send();
  };

  if (collapsed) return <QuestionBar agent={agent} count={questions.length} onExpand={props.onExpand} />;
  const q = questions[state.index];
  return <Animated.View style={{ opacity, transform: [{ translateY: travel }] }}>
    <QuestionSheetBody questions={questions} state={state} toolName={request.toolName} online={props.online} sending={sending} error={error}
      otherOpen={!!(q && otherOpen[q.question])} maxHeight={props.maxHeight} bottomPadding={props.bottomPadding} questionScrolls={props.largeText}
      onPick={pick} onOpenOther={() => { Haptics.selectionAsync().catch(() => {}); if (q) setOtherOpen(open => ({ ...open, [q.question]: true })); }}
      onType={text => update(typeOther(questions, state, text, request.toolName))} onGo={go} onSkipAll={skipAll} onAction={action}
      onCollapse={collapse} dragHandlers={drag.panHandlers} scrollRef={scroll} onOtherFocus={() => setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 250)} />
  </Animated.View>;
}

export const questionStyles = themedStyles(() => StyleSheet.create({
  // Docked where the composer sits, in the composer's own surface and corner.
  sheet: { marginHorizontal: 10, marginTop: 4, backgroundColor: palette.surface, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.fieldBorder, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 18, shadowOffset: { width: 0, height: -2 }, elevation: 10 },
  top: { paddingHorizontal: 14, paddingBottom: 6 },
  grabberTarget: { alignSelf: 'center', paddingHorizontal: 20, paddingTop: 7, paddingBottom: 8 },
  grabber: { width: 36, height: 5, borderRadius: 2.5, backgroundColor: palette.borderStrong },
  // The caps header shares a line with the stepper and ✕, so the question gets the full width.
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 36, marginTop: -6, marginRight: -8 },
  caps: { flex: 1, minWidth: 0, color: palette.textTertiary, fontFamily: 'Inter', fontSize: 11, fontWeight: '600', letterSpacing: 0.6 },
  question: { color: palette.text, fontFamily: 'Inter', fontSize: 17, lineHeight: 23, fontWeight: '500', paddingRight: 4, paddingBottom: 4 },
  stepper: { flexDirection: 'row', alignItems: 'center' },
  count: { color: palette.textTertiary, fontFamily: 'Inter', fontSize: 12, fontVariant: ['tabular-nums'], minWidth: 34, textAlign: 'center' },
  iconButton: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  dim: { opacity: 0.35 },
  pressed: { opacity: 0.6 },
  // The footer's line and button never squeeze the options out of view.
  options: { flexGrow: 0, flexShrink: 1, minHeight: 120 },
  scrolledQuestion: { paddingHorizontal: 8, paddingBottom: 4 },
  optionsContent: { paddingHorizontal: 6, paddingBottom: 4, gap: 2 },
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 12 },
  rowSelected: { backgroundColor: palette.selection },
  rowPressed: { backgroundColor: palette.hover },
  mark: { width: 24, height: 24, borderRadius: 6, backgroundColor: palette.inset, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start', marginTop: 1 },
  markOn: { backgroundColor: palette.accent },
  number: { color: palette.textSecondary, fontFamily: 'Inter', fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  rowText: { flex: 1, minWidth: 0, gap: 2, justifyContent: 'center', minHeight: 26 },
  label: { color: palette.text, fontFamily: 'Inter', fontSize: 15, lineHeight: 21 },
  description: { color: palette.textSecondary, fontFamily: 'Inter', fontSize: 13, lineHeight: 18 },
  checkbox: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: palette.borderStrong, alignItems: 'center', justifyContent: 'center' },
  checkboxOn: { backgroundColor: palette.accent, borderColor: palette.accent },
  preview: { marginLeft: 46, marginRight: 10, marginTop: 4, marginBottom: 6, borderRadius: 8, backgroundColor: palette.code },
  previewContent: { padding: 10 },
  previewText: { color: palette.text, fontFamily: 'JetBrainsMono', fontSize: 12, lineHeight: 18 },
  otherOpen: { paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4, gap: 8 },
  otherHeading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  otherLabel: { color: palette.text, fontFamily: 'Inter', fontSize: 15 },
  otherInput: { minHeight: 76, maxHeight: 140, color: palette.text, backgroundColor: palette.field, borderRadius: 12, borderWidth: 1, borderColor: palette.fieldBorderFocused, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontFamily: 'Inter', fontSize: 15, lineHeight: 21 },
  footer: { paddingHorizontal: 12, paddingTop: 8, gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4 },
  status: { flex: 1, color: palette.textSecondary, fontFamily: 'Inter', fontSize: 13, lineHeight: 18 },
  primary: { minHeight: 48, borderRadius: 12, backgroundColor: palette.text, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16 },
  primaryDisabled: { backgroundColor: palette.inset },
  primaryLabel: { color: palette.canvas, fontFamily: 'Inter', fontSize: 15, fontWeight: '600' },
  primaryLabelDisabled: { color: palette.textTertiary },
  bar: { minHeight: 44, marginHorizontal: 10, marginTop: 2, marginBottom: 2, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 13, paddingRight: 13, borderRadius: 14, backgroundColor: palette.surfaceRaised, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.borderStrong },
  barText: { flex: 1, minWidth: 0, color: palette.text, fontFamily: 'Inter', fontSize: 13.5, fontWeight: '500' },
  barAction: { color: palette.text, fontFamily: 'Inter', fontSize: 13.5, fontWeight: '600' },
  readBack: { marginLeft: 22, marginTop: 2, marginBottom: 4, paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: palette.border, gap: 8 },
  readBackItem: { gap: 2 },
  readBackQuestion: { color: palette.textSecondary, fontFamily: 'Inter', fontSize: 12.5, lineHeight: 17 },
  readBackAnswer: { color: palette.text, fontFamily: 'Inter', fontSize: 13.5, lineHeight: 19, fontWeight: '500' },
  readBackSkipped: { color: palette.textTertiary, fontFamily: 'Inter', fontSize: 13.5, fontWeight: '500' },
  gone: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 2 },
  goneText: { color: palette.textTertiary, fontFamily: 'Inter', fontSize: 12.5 },
}));
const q$ = questionStyles;

/** "Answered on the Mac" / "The agent stopped asking", in the transcript. */
export function QuestionGoneLine({ text }: { text: string }) {
  return <View accessible accessibilityLabel={text} style={q$.gone}><Glyph name="questionmark.bubble" size={13} color={palette.textTertiary} /><Text style={q$.goneText}>{text}</Text></View>;
}
