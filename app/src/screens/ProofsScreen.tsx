import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Animated, PanResponder, Pressable, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useTranslation} from 'react-i18next';
import i18n from '../i18n';
import {CIRCUIT_IDS, type CircuitId} from '../config/circuits';
import {
  DEPTHS,
  RelayError,
  InputError,
  checkConditions,
  checkLabel,
  MAX_LABEL_LENGTH,
  complexesWithoutBuildings,
  roadSearches,
  PLACES_PER_VIEW,
  readPlacesUntil,
  pageCount,
  placeOptions,
  regionLabel,
  type BirthCondition,
  type Depth,
  type RegionArea,
  type SearchItem,
} from '@kproof/sdk';
import {kv} from '../app/deps';
import {handleIncomingUrl} from '../app/deepLinks';
import {BUILD_ENV} from '../config/buildEnv';
import {SI_DO} from '../domain/regions';
import {AppError, toAppError} from '../errors';
import {createInAppRequest, type InAppAsk} from '../services/inAppProof';
import {searchPage, searchPlaces} from '../services/placeSearch';
import {initialCard, nextCard, readPrefs, writePrefs, type CardPrefs} from '../state/prefs';
import {session, useSession} from '../state/session';
import {Icon, OutlineButton, Panel, Txt} from '../ui/components';
import {cardColor, cardPlain, conditionLines, regionName} from '../ui/describe';
import {ConditionEditor} from '../ui/ConditionEditor';
import {FormError, PRESETS, WHAT, fromConditions, toConditions, type Blocks, type PresetKey} from '../domain/conditionForm';
import {TAB_SCROLL_BOTTOM, colors} from '../ui/theme';

/** Up to this many places in one region request (the SDK's MAX_REGIONS). */
export const MAX_PLACES = 16;
/** How far a sideways swipe on the results must travel to turn them. */
const SWIPE_DISTANCE = 50;

/**
 * The age card's request as it stands: the conditions and the label, or why
 * it cannot be asked for (a message in the app's language).
 */
export function ageAsk(blocks: Blocks, label: string): {ok: true; conditions: BirthCondition[]; label: string} | {ok: false; problem: string} {
  const t = i18n.t.bind(i18n);
  let conditions: BirthCondition[];
  try {
    // The rows, then the SDK's own rules over the result (the same ones the request is built with).
    conditions = checkConditions(toConditions(blocks));
  } catch (err) {
    if (err instanceof FormError) {
      const width = err.what === undefined ? 0 : WHAT[err.what].width;
      return {ok: false, problem: t(`proofs.cond.error.${err.key}`, {what: err.what === undefined ? '' : t(`proofs.cond.what.${err.what}`), width})};
    }
    if (err instanceof InputError) return {ok: false, problem: t('proofs.cond.error.malformed', {detail: err.message})};
    throw err;
  }
  try {
    return {ok: true, conditions, label: checkLabel(label)};
  } catch (err) {
    if (err instanceof InputError) return {ok: false, problem: t(err.problem === 'too_long' ? 'proofs.cond.error.labelLong' : 'proofs.cond.error.labelEmpty', {max: MAX_LABEL_LENGTH})};
    throw err;
  }
}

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
  // The age question, as on the demo page: a preset fills the condition rows
  // and the label; changing a row by hand leaves no preset chosen. The label
  // is what the person reads on the request screen, above every condition.
  const [agePreset, setAgePreset] = useState<PresetKey | null>('adult');
  const [ageBlocks, setAgeBlocks] = useState<Blocks>(() => fromConditions(PRESETS[0].make()));
  const [ageLabel, setAgeLabel] = useState<string>(() => i18n.t('proofs.agePresets.adult'));
  const age = ageAsk(ageBlocks, ageLabel);
  const choosePreset = (key: PresetKey) => {
    const preset = PRESETS.find((p) => p.key === key);
    if (preset === undefined) throw new Error(`Unknown age preset '${key}'. Known: ${PRESETS.map((p) => p.key).join(', ')}.`);
    setAgePreset(key);
    setAgeBlocks(fromConditions(preset.make()));
    setAgeLabel(t(`proofs.agePresets.${key}`));
  };
  const editBlocks = (blocks: Blocks) => {
    setAgePreset(null);
    setAgeBlocks(blocks);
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
    if (places.length >= MAX_PLACES) return;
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
  const lackingNames =
    lacking.length > 3 ? t('proofs.andMore', {names: lacking.slice(0, 3).join(', '), rest: lacking.length - 3}) : lacking.join(', ');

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
                  <View style={styles.options}>
                    {PRESETS.map((p) => (
                      <Pressable
                        key={p.key}
                        accessibilityRole="radio"
                        accessibilityState={{selected: agePreset === p.key}}
                        onPress={() => choosePreset(p.key)}
                        hitSlop={{top: 4, bottom: 4}}
                        testID={`proofs-age-${p.key}`}
                        style={[styles.option, agePreset === p.key && styles.optionOn]}>
                        <Txt weight={agePreset === p.key ? 'bold' : 'regular'} size={13} color={agePreset === p.key ? colors.white : colors.ink}>
                          {t(`proofs.agePresets.${p.key}`)}
                        </Txt>
                      </Pressable>
                    ))}
                  </View>
                  <ConditionEditor blocks={ageBlocks} onChange={editBlocks} />
                  <View style={styles.labelBox}>
                    <Txt weight="semibold" size={13}>
                      {t('proofs.cond.labelTitle')}
                    </Txt>
                    <TextInput
                      value={ageLabel}
                      onChangeText={setAgeLabel}
                      maxLength={MAX_LABEL_LENGTH}
                      placeholder={t('proofs.cond.labelPlaceholder')}
                      placeholderTextColor={colors.faint}
                      style={styles.searchInput}
                      testID="proofs-age-label"
                    />
                    <Txt size={12} color={colors.muted}>
                      {t('proofs.cond.labelHelp', {max: MAX_LABEL_LENGTH})}
                    </Txt>
                  </View>
                  {age.ok ? (
                    <View style={styles.preview} testID="proofs-age-preview">
                      <Txt weight="semibold" size={13} color={colors.muted}>
                        {t('proofs.cond.previewTitle')}
                      </Txt>
                      <Txt weight="bold" size={15}>
                        {age.label}
                      </Txt>
                      {conditionLines(age.conditions).map((lines, g) => (
                        <View key={g} style={styles.previewGroup}>
                          {g > 0 ? (
                            <Txt weight="bold" size={12} color={colors.blue}>
                              {t('request.conditionsOr')}
                            </Txt>
                          ) : null}
                          {lines.map((line, i) => (
                            <Txt key={i} size={13} testID="proofs-age-line">
                              {i === 0 ? '• ' : `${t('request.conditionsAnd')} `}
                              {line}
                            </Txt>
                          ))}
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Txt weight="semibold" size={13} color={colors.red} testID="proofs-age-problem">
                      {age.problem}
                    </Txt>
                  )}
                </View>
              ) : null}
              {circuit === 'mdl_kr_region' ? (
                <View style={styles.block}>
                  <Txt size={13} color={colors.muted}>
                    {t('proofs.regionHelp')}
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
                          {t(`proofs.depths.${d}`)}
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
                          placeholder={t('proofs.searchPlaceholder')}
                          placeholderTextColor={colors.muted}
                          returnKeyType="search"
                          autoCorrect={false}
                          maxLength={60}
                          style={styles.searchInput}
                          testID="proofs-search-input"
                        />
                        <OutlineButton label={t('proofs.search')} onPress={() => void runSearch()} disabled={searching || query.trim().length < 2} testID="proofs-search" />
                      </View>
                      {results === null || results.total === 0 ? null : (
                        <View style={styles.resultsHead}>
                          <Txt size={13} color={colors.muted} style={styles.flex}>
                            {t('proofs.resultsCount', {total: results.total.toLocaleString('ko-KR'), places: options.length})}
                            {paging && shown.length > 0 ? ` · ${t('proofs.range', {from: view * PLACES_PER_VIEW + 1, to: view * PLACES_PER_VIEW + shown.length})}` : ''}
                            {results.note === 'none' ? ` · ${t('proofs.moreNone')}` : results.note === 'end' ? ` · ${t('proofs.noMorePlaces')}` : ''}
                          </Txt>
                          {paging ? (
                            <View style={styles.arrows}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('proofs.prevPlaces')}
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
                                accessibilityLabel={t('proofs.nextPlaces')}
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
                            {t('proofs.roadHint')}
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
                          {t('proofs.noBuildings', {count: lacking.length, names: lackingNames})}
                        </Txt>
                      )}
                      {results === null ? null : options.length === 0 ? (
                        <Txt size={13} color={colors.muted}>
                          {results.items.length === 0 ? t('proofs.searchEmpty') : t('proofs.searchNone')}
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
                              label={t('proofs.add')}
                              // At the building depth a building of the complex must be picked first.
                              disabled={places.length >= MAX_PLACES || (depth === 'building' && buildings[o.label] === undefined)}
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
                    {t('proofs.places')}
                  </Txt>
                  {places.length === 0 ? (
                    <Txt size={13} color={colors.muted}>
                      {t('proofs.placesEmpty')}
                    </Txt>
                  ) : (
                    places.map((p) => (
                      <View key={regionLabel(p)} style={styles.result} testID="proofs-place">
                        <Txt size={14} style={styles.flex}>
                          {regionLabel(p)}
                        </Txt>
                        <OutlineButton label={t('proofs.remove')} onPress={() => setPlaces(places.filter((x) => regionLabel(x) !== regionLabel(p)))} testID={`proofs-remove-${regionLabel(p)}`} />
                      </View>
                    ))
                  )}
                  <Txt size={12} color={colors.muted}>
                    {t('proofs.placesLimit', {max: MAX_PLACES})}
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
                      if (!age.ok) session.showError('E1005', age.problem);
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
