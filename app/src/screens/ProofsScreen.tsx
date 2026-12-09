import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Animated, PanResponder, Pressable, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useTranslation} from 'react-i18next';
import {useCurrentLanguage} from '../i18n';
import {CIRCUIT_IDS, type CircuitId} from '../config/circuits';
import {
  DEPTHS,
  MAX_CONDITIONS,
  MAX_LABEL_LENGTH,
  MAX_REGIONS,
  PLACE_TEXT,
  PRESETS,
  RelayError,
  SI_DO,
  SWIPE_DISTANCE,
  activePreset,
  applyPreset,
  formPreview,
  formRequest,
  formText,
  labelOf,
  prefilledLabel,
  startForm,
  typeLabel,
  FormError,
  type ConditionForm,
  complexesWithoutBuildings,
  roadSearches,
  PLACES_PER_VIEW,
  readPlacesUntil,
  pageCount,
  placeOptions,
  regionLabel,
  type Depth,
  type RegionArea,
  type SearchItem,
} from '@kproof/sdk';
import {kv} from '../app/deps';
import {handleIncomingUrl} from '../app/deepLinks';
import {BUILD_ENV} from '../config/buildEnv';
import {AppError, toAppError} from '../errors';
import {createInAppRequest, type InAppAsk} from '../services/inAppProof';
import {searchPage, searchPlaces} from '../services/placeSearch';
import {initialCard, nextCard, readPrefs, writePrefs, type CardPrefs} from '../state/prefs';
import {session, useSession} from '../state/session';
import {Icon, OutlineButton, Panel, Txt} from '../ui/components';
import {cardColor, cardPlain, conditionLines, regionName} from '../ui/describe';
import {ConditionEditor} from '../ui/ConditionEditor';
import {TAB_SCROLL_BOTTOM, colors} from '../ui/theme';

function relayErrorCode(err: unknown): AppError {
  if (err instanceof RelayError) {
    if (err.kind === 'network') return new AppError('E3001', `relay: ${err.message}`);
    if (err.kind === 'refused') return new AppError('E3002', `relay HTTP ${err.status}: ${err.message}`);
    return new AppError('E3003', `relay ${err.kind} (HTTP ${err.status}): ${err.message}`);
  }
  return toAppError(err, 'E3003');
}

export function ProofsScreen() {
  const {t} = useTranslation();
  const vault = useSession((s) => s.vault);
  const imported = (vault?.cards ?? []).map((c) => c.type);
  const [prefs, setPrefs] = useState<CardPrefs>({});
  // The age question, drawn from the SDK's form as the demo page is: a preset
  // fills the active block only; the label follows the blocks until typed.
  const lang = useCurrentLanguage();
  const T = formText(lang);
  const P = PLACE_TEXT[lang];
  const [ageForm, setAgeForm] = useState<ConditionForm>(() => startForm('adult', new Date()));
  const [ageRefusal, setAgeRefusal] = useState<string | null>(null);
  const age = formRequest(ageForm, lang);
  // The conditions show as soon as every row is complete, title or not.
  const agePreview = formPreview(ageForm, lang);
  const changeAge = (next: ConditionForm) => {
    setAgeRefusal(null);
    setAgeForm(next);
  };
  const choosePreset = (key: (typeof PRESETS)[number]['key']) => {
    try {
      changeAge(applyPreset(ageForm, key, new Date()));
    } catch (err) {
      if (!(err instanceof FormError)) throw err;
      setAgeRefusal(T.formProblem.tooMany(MAX_CONDITIONS));
    }
  };
  // The region: how far to check, the places picked (fixed at that depth), and
  // the search. Nothing here is taken from the person's ID.
  const [depth, setDepth] = useState<Depth>('complex');
  const [places, setPlaces] = useState<RegionArea[]>([]);
  const [query, setQuery] = useState('');
  // Results: the word searched (after any retry), the addresses read so far
  // and how many exist. Many addresses fold into one place at the chosen depth,
  // so places are shown ten at a time behind arrows: the next arrow reads
  // further addresses only when the places found run out, the previous arrow
  // shows places already found without searching again.
  const [results, setResults] = useState<{word: string; total: number; loaded: number; items: SearchItem[]; note: 'none' | 'end' | null} | null>(null);
  const [view, setView] = useState(0);
  const [buildings, setBuildings] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const searchDeps = {environment: BUILD_ENV, fetchImpl: (url: string) => fetch(url)};

  const chooseDepth = (d: Depth) => {
    setDepth(d);
    setView(0);
    setPlaces([]);
    setBuildings({});
  };
  const addPlace = (region: RegionArea) => {
    if (places.length >= MAX_REGIONS) return;
    if (places.some((p) => regionLabel(p) === regionLabel(region))) return;
    setPlaces([...places, region]);
  };
  const runSearch = async (word: string = query) => {
    if (word.trim().length < 2) return;
    setSearching(true);
    try {
      const found = await searchPlaces(searchDeps, word, depth);
      // A full first page of places: read on until there are more than ten (or no more addresses).
      const read = await readPlacesUntil({items: found.items, total: found.total, loaded: 1}, depth, PLACES_PER_VIEW, (page) =>
        searchPage(searchDeps, found.word, page),
      );
      setResults({word: found.word, ...read, note: null});
      setView(0);
    } catch (err) {
      const e = toAppError(err, 'E3009');
      session.showError(e.code, e.detail);
    } finally {
      setSearching(false);
    }
  };
  const nextPlaces = async () => {
    if (results === null) return;
    const shownUpTo = (view + 1) * PLACES_PER_VIEW;
    setSearching(true);
    try {
      // Enough for a full next page, and one more to know whether another follows.
      const read = await readPlacesUntil(results, depth, shownUpTo + PLACES_PER_VIEW, (page) => searchPage(searchDeps, results.word, page));
      const moved = placeOptions(read.items, depth).length > shownUpTo;
      if (moved) setView(view + 1);
      setResults({word: results.word, ...read, note: moved ? null : read.loaded < pageCount(read.total) ? 'none' : 'end'});
    } catch (err) {
      const e = toAppError(err, 'E3009');
      session.showError(e.code, e.detail);
    } finally {
      setSearching(false);
    }
  };
  const options = results === null || depth === 'sido' ? [] : placeOptions(results.items, depth);
  const shown = options.slice(view * PLACES_PER_VIEW, (view + 1) * PLACES_PER_VIEW);
  const moreAddresses = results !== null && results.loaded < pageCount(results.total);
  const paging = options.length > PLACES_PER_VIEW || moreAddresses;
  // At the building depth, complexes the search names no building for are left out and named.
  const lacking = results === null || depth !== 'building' ? [] : complexesWithoutBuildings(results.items);
  const canPrev = view > 0;
  const canNext = view * PLACES_PER_VIEW + shown.length < options.length || moreAddresses;
  // Turning a view: the arrows, or a sideways swipe on the list. The list
  // follows the finger and slides in from the side it was pushed toward.
  const slide = useRef(new Animated.Value(0)).current;
  const slideIn = (from: number) => {
    slide.setValue(from);
    Animated.timing(slide, {toValue: 0, duration: 180, useNativeDriver: true}).start();
  };
  const goPrev = () => {
    if (!canPrev || searching || results === null) return;
    setView(view - 1);
    setResults({...results, note: null});
    slideIn(-48);
  };
  const goNext = async () => {
    if (!canNext || searching) return;
    await nextPlaces();
    slideIn(48);
  };
  const turn = useRef({goPrev, goNext});
  turn.current = {goPrev, goNext};
  const swipe = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderMove: (_e, g) => slide.setValue(g.dx * 0.4),
      onPanResponderRelease: (_e, g) => {
        if (g.dx <= -SWIPE_DISTANCE) void turn.current.goNext();
        else if (g.dx >= SWIPE_DISTANCE) turn.current.goPrev();
        else Animated.spring(slide, {toValue: 0, useNativeDriver: true}).start();
      },
      onPanResponderTerminate: () => Animated.spring(slide, {toValue: 0, useNativeDriver: true}).start(),
    }),
  ).current;
  // One complex can be registered under two spellings at two entrances; the
  // search finds only the words typed, so its road is offered to search again.
  const roads = results === null || (depth !== 'complex' && depth !== 'building') ? [] : roadSearches(results.items);

  const startInApp = async (ask: InAppAsk) => {
    setStarting(ask.circuitId);
    try {
      const created = await createInAppRequest({environment: BUILD_ENV, fetchImpl: fetch}, ask);
      console.log(`[in-app] request ${created.requestId} for ${created.circuitId}`);
      session.setInAppRequest(created);
      // The ordinary path from here: the same handler a link from a service goes through.
      await handleIncomingUrl(created.deepLink);
    } catch (err) {
      const e = relayErrorCode(err);
      session.showError(e.code, e.detail);
    } finally {
      setStarting(null);
    }
  };

  useEffect(() => {
    readPrefs(kv).then(setPrefs, (err) => console.log(`[prefs] read failed: ${String(err)}`));
  }, []);

  const cycle = useCallback(
    (circuit: CircuitId) => {
      const current = initialCard(prefs, circuit, imported);
      if (current === null) return;
      const next = {...prefs, [circuit]: nextCard(current, imported)};
      setPrefs(next);
      writePrefs(kv, next).catch((err) => console.log(`[prefs] write failed: ${String(err)}`));
    },
    [prefs, imported],
  );

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Txt weight="bold" size={26}>
          {t('proofs.title')}
        </Txt>
        <Txt size={14} color={colors.muted}>
          {t('proofs.intro')}
        </Txt>
        <Panel style={styles.howTo}>
          <Txt size={14}>{t('proofs.howTo')}</Txt>
        </Panel>
        <Txt weight="bold" size={14} color={colors.muted} style={styles.label}>
          {t('proofs.canProve')}
        </Txt>
        {CIRCUIT_IDS.map((circuit) => {
          const card = initialCard(prefs, circuit, imported);
          return (
            <Panel key={circuit} style={styles.row}>
              <View style={styles.rowHead}>
                <Txt weight="bold" size={16} style={styles.rowTitle}>
                  {t(`facts.${circuit}`)}
                </Txt>
                {/* Wraps under the title when both do not fit on one line (English card names are long). */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{disabled: card === null}}
                  style={({pressed}) => [styles.picker, {opacity: pressed ? 0.7 : 1}]}
                  hitSlop={{top: 4, bottom: 4}}
                  onPress={() => cycle(circuit)}
                  disabled={card === null}
                  testID={`proofs-card-${circuit}`}>
                  <View style={[styles.swatch, {backgroundColor: card === null ? colors.faint : cardColor(card)}]} />
                  <Txt weight="semibold" size={13} style={styles.pickerLabel} numberOfLines={1}>
                    {card === null ? t('proofs.noCard') : cardPlain(card)}
                  </Txt>
                  {card === null || imported.length < 2 ? null : <Icon name="chevronDown" size={14} color={colors.muted} />}
                </Pressable>
              </View>
              <Txt size={14} color={colors.muted}>
                {t(`factDesc.${circuit}`)}
              </Txt>
              {circuit === 'mdl_kr_age' ? (
                <View style={styles.block}>
                  <Txt size={12} color={colors.muted}>
                    {T.ui.presetsHelp}
                  </Txt>
                  <View style={styles.options}>
                    {PRESETS.map((p) => {
                      const on = activePreset(ageForm) === p.key;
                      return (
                        <Pressable
                          key={p.key}
                          accessibilityRole="radio"
                          accessibilityState={{selected: on}}
                          onPress={() => choosePreset(p.key)}
                          hitSlop={{top: 4, bottom: 4}}
                          testID={`proofs-age-${p.key}`}
                          style={[styles.option, on && styles.optionOn]}>
                          <Txt weight={on ? 'bold' : 'regular'} size={13} color={on ? colors.white : colors.ink}>
                            {T.presets[p.key]}
                          </Txt>
                        </Pressable>
                      );
                    })}
                  </View>
                  <ConditionEditor form={ageForm} lang={lang} onChange={changeAge} onRefused={setAgeRefusal} />
                  {ageRefusal === null ? null : (
                    <Txt weight="semibold" size={13} color={colors.red} testID="proofs-age-refusal">
                      {ageRefusal}
                    </Txt>
                  )}
                  <View style={styles.labelBox}>
                    <Txt weight="semibold" size={13}>
                      {T.ui.labelTitle} ({T.ui.labelLimit(MAX_LABEL_LENGTH)})
                    </Txt>
                    <TextInput
                      value={labelOf(ageForm, lang)}
                      onChangeText={(text) => changeAge(typeLabel(ageForm, text))}
                      maxLength={MAX_LABEL_LENGTH}
                      placeholder={T.ui.labelPlaceholder}
                      placeholderTextColor={colors.faint}
                      style={styles.searchInput}
                      testID="proofs-age-label"
                    />
                    <Txt size={12} color={colors.muted} testID="proofs-age-label-help">
                      {ageForm.typedLabel !== null ? T.ui.labelHelpTyped : prefilledLabel(ageForm, lang) !== null ? T.ui.labelHelpPrefilled : T.ui.labelHelpNeed}
                    </Txt>
                  </View>
                  {agePreview.conditions === null ? null : (
                    <View style={styles.preview} testID="proofs-age-preview">
                      <Txt weight="semibold" size={13} color={colors.muted}>
                        {T.ui.previewTitle}
                      </Txt>
                      {agePreview.label === '' ? null : (
                        <Txt weight="bold" size={15}>
                          {agePreview.label}
                        </Txt>
                      )}
                      {conditionLines(agePreview.conditions).map((lines, g) => (
                        <View key={g} style={styles.previewGroup}>
                          {g > 0 ? (
                            <Txt weight="bold" size={12} color={colors.blue}>
                              {T.ui.or}
                            </Txt>
                          ) : null}
                          {lines.map((line, i) => (
                            <Txt key={i} size={13} testID="proofs-age-line">
                              {i === 0 ? '• ' : `${T.ui.and} `}
                              {line}
                            </Txt>
                          ))}
                        </View>
                      ))}
                    </View>
                  )}
                  {agePreview.problems.length === 0 ? null : (
                    <View style={styles.previewGroup} testID="proofs-age-problems">
                      {agePreview.problems.map((p, i) => (
                        <Txt key={i} weight="semibold" size={13} color={colors.red} testID="proofs-age-problem">
                          {p}
                        </Txt>
                      ))}
                    </View>
                  )}
                </View>
              ) : null}
              {circuit === 'mdl_kr_region' ? (
                <View style={styles.block}>
                  <Txt size={13} color={colors.muted} testID="proofs-region-help">
                    {P.help.map((part, i) => (
                      <Txt key={i} size={13} weight={part.bold ? 'bold' : 'regular'} color={part.bold ? colors.ink : colors.muted}>
                        {part.text}
                      </Txt>
                    ))}
                  </Txt>
                  <View style={styles.options}>
                    {DEPTHS.map((d) => (
                      <Pressable
                        key={d}
                        accessibilityRole="radio"
                        accessibilityState={{selected: depth === d}}
                        onPress={() => chooseDepth(d)}
                        hitSlop={{top: 4, bottom: 4}}
                        testID={`proofs-depth-${d}`}
                        style={[styles.option, depth === d && styles.optionOn]}>
                        <Txt weight={depth === d ? 'bold' : 'regular'} size={13} color={depth === d ? colors.white : colors.ink}>
                          {P.depths[d]}
                        </Txt>
                      </Pressable>
                    ))}
                  </View>
                  {depth === 'sido' ? (
                    <View style={styles.options}>
                      {SI_DO.map((s) => (
                        <Pressable
                          key={s}
                          accessibilityRole="button"
                          onPress={() => addPlace({area: s})}
                          hitSlop={{top: 4, bottom: 4}}
                          testID={`proofs-sido-${s}`}
                          style={styles.option}>
                          <Txt size={13}>{regionName(s)}</Txt>
                        </Pressable>
                      ))}
                    </View>
                  ) : (
                    <View style={styles.block}>
                      <View style={styles.searchRow}>
                        <TextInput
                          value={query}
                          onChangeText={setQuery}
                          onSubmitEditing={() => void runSearch()}
                          placeholder={P.searchPlaceholder}
                          placeholderTextColor={colors.muted}
                          returnKeyType="search"
                          autoCorrect={false}
                          maxLength={60}
                          style={styles.searchInput}
                          testID="proofs-search-input"
                        />
                        <OutlineButton label={P.search} onPress={() => void runSearch()} disabled={searching || query.trim().length < 2} testID="proofs-search" />
                      </View>
                      {results === null || results.total === 0 ? null : (
                        <View style={styles.resultsHead}>
                          <Txt size={13} color={colors.muted} style={styles.flex}>
                            {P.resultsCount(results.total, options.length)}
                            {paging && shown.length > 0 ? ` · ${P.range(view * PLACES_PER_VIEW + 1, view * PLACES_PER_VIEW + shown.length)}` : ''}
                            {results.note === 'none' ? ` · ${P.moreNone}` : results.note === 'end' ? ` · ${P.noMorePlaces}` : ''}
                          </Txt>
                          {paging ? (
                            <View style={styles.arrows}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={P.prevPlaces}
                                accessibilityState={{disabled: searching || !canPrev}}
                                disabled={searching || !canPrev}
                                onPress={goPrev}
                                hitSlop={8}
                                testID="proofs-prev"
                                style={[styles.arrow, (searching || !canPrev) && styles.arrowOff]}>
                                <Icon name="chevronLeft" size={18} color={colors.blue} />
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={P.nextPlaces}
                                accessibilityState={{disabled: searching || !canNext}}
                                disabled={searching || !canNext}
                                onPress={() => void goNext()}
                                hitSlop={8}
                                testID="proofs-next"
                                style={[styles.arrow, (searching || !canNext) && styles.arrowOff]}>
                                <Icon name="chevronRight" size={18} color={colors.blue} />
                              </Pressable>
                            </View>
                          ) : null}
                        </View>
                      )}
                      {roads.length === 0 ? null : (
                        <View style={styles.roads} testID="proofs-roads">
                          <Txt size={13} color={colors.muted}>
                            {P.roadHint}
                          </Txt>
                          {roads.map((r) => (
                            <Pressable
                              key={r.query}
                              accessibilityRole="button"
                              disabled={searching}
                              onPress={() => {
                                setQuery(r.query);
                                void runSearch(r.query);
                              }}
                              testID={`proofs-road-${r.query}`}
                              style={styles.roadChip}>
                              <Txt size={13} color={colors.blue}>
                                {r.query}
                              </Txt>
                            </Pressable>
                          ))}
                        </View>
                      )}
                      {lacking.length === 0 ? null : (
                        <Txt size={13} color={colors.muted} testID="proofs-no-buildings">
                          {P.noBuildings(lacking)}
                        </Txt>
                      )}
                      {results === null ? null : options.length === 0 ? (
                        <Txt size={13} color={colors.muted}>
                          {results.items.length === 0 ? P.searchEmpty : P.searchNone(P.depths[depth])}
                        </Txt>
                      ) : (
                        <Animated.View {...swipe.panHandlers} testID="proofs-results" style={[styles.resultList, {transform: [{translateX: slide}]}]}>
                        {shown.map((o) => (
                          <View key={o.label} style={styles.result}>
                            <Txt size={14} style={styles.flex}>
                              {o.label}
                            </Txt>
                            {depth === 'building' ? (
                              <View style={styles.options}>
                                {o.buildings.map((b) => (
                                  <Pressable
                                    key={b}
                                    accessibilityRole="radio"
                                    accessibilityState={{selected: buildings[o.label] === b}}
                                    onPress={() => setBuildings({...buildings, [o.label]: b})}
                                    testID={`proofs-building-${o.label}-${b}`}
                                    style={[styles.option, buildings[o.label] === b && styles.optionOn]}>
                                    <Txt size={13} color={buildings[o.label] === b ? colors.white : colors.ink}>
                                      {b}
                                    </Txt>
                                  </Pressable>
                                ))}
                              </View>
                            ) : null}
                            <OutlineButton
                              label={P.add}
                              // At the building depth a building of the complex must be picked first.
                              disabled={places.length >= MAX_REGIONS || (depth === 'building' && buildings[o.label] === undefined)}
                              onPress={() => addPlace(depth === 'building' ? {...o.region, building: buildings[o.label]!} : o.region)}
                              testID={`proofs-add-${o.label}`}
                            />
                          </View>
                        ))}
                        </Animated.View>
                      )}
                    </View>
                  )}
                  <Txt weight="bold" size={14}>
                    {P.places}
                  </Txt>
                  {places.length === 0 ? (
                    <Txt size={13} color={colors.muted}>
                      {P.placesEmpty}
                    </Txt>
                  ) : (
                    places.map((p) => (
                      <View key={regionLabel(p)} style={styles.result} testID="proofs-place">
                        <Txt size={14} style={styles.flex}>
                          {regionLabel(p)}
                        </Txt>
                        <OutlineButton label={P.remove} onPress={() => setPlaces(places.filter((x) => regionLabel(x) !== regionLabel(p)))} testID={`proofs-remove-${regionLabel(p)}`} />
                      </View>
                    ))
                  )}
                  <Txt size={12} color={colors.muted}>
                    {P.placesNote(MAX_REGIONS)}
                  </Txt>
                </View>
              ) : null}
              {card === null ? null : (
                <OutlineButton
                  label={starting === circuit ? t('proofs.starting') : t('proofs.tryInApp')}
                  // A region proof needs at least one place to ask about.
                  // A region proof needs a place; an age proof a range the SDK accepts.
                  disabled={(circuit === 'mdl_kr_region' && places.length === 0) || (circuit === 'mdl_kr_age' && !age.ok)}
                  testID={`proofs-try-${circuit}`}
                  onPress={() => {
                    if (starting !== null) return;
                    if (circuit === 'mdl_kr_ownership') void startInApp({circuitId: circuit});
                    // International age today, as a birth-date range (the circuit reads no clock).
                    else if (circuit === 'mdl_kr_age') {
                      if (!age.ok) session.showError('E1005', age.problems.join(' '));
                      else void startInApp({circuitId: circuit, label: age.label, conditions: age.conditions});
                    }
                    else if (places.length === 0) session.showError('E1005', 'add a place first');
                    else void startInApp({circuitId: circuit, regions: places});
                  }}
                />
              )}
            </Panel>
          );
        })}
        <Txt size={12} color={colors.muted}>
          {t('proofs.pickNote')}
        </Txt>
        <Txt size={12} color={colors.muted}>
          {t('proofs.inAppNote')}
        </Txt>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.paper},
  scroll: {padding: 16, paddingTop: 12, paddingBottom: TAB_SCROLL_BOTTOM, gap: 10},
  howTo: {padding: 16},
  label: {marginTop: 8},
  row: {padding: 16, gap: 8},
  rowHead: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: 8, rowGap: 8},
  rowTitle: {maxWidth: '100%'},
  picker: {
    minHeight: 36,
    maxWidth: '100%',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 999,
    backgroundColor: colors.paper,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  swatch: {width: 8, height: 8, borderRadius: 999},
  pickerLabel: {flexShrink: 1},
  options: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  block: {gap: 8},
  searchRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  searchInput: {flex: 1, minHeight: 40, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 12, backgroundColor: colors.white, color: colors.ink, fontSize: 15},
  result: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8},
  resultsHead: {flexDirection: 'row', alignItems: 'center', gap: 8},
  resultList: {gap: 8},
  arrows: {flexDirection: 'row', gap: 8},
  arrow: {width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white},
  arrowOff: {opacity: 0.35},
  roads: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6},
  labelBox: {gap: 6},
  preview: {gap: 4, padding: 12, borderRadius: 12, backgroundColor: colors.blueTint},
  previewGroup: {gap: 2},
  roadChip: {paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  flex: {flex: 1, minWidth: 140},
  option: {minHeight: 36, justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 12, backgroundColor: colors.paper},
  optionOn: {backgroundColor: colors.blue, borderColor: colors.blue},
});
