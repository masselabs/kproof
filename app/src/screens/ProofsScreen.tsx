import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Animated, PanResponder, Pressable, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useTranslation} from 'react-i18next';
import i18n from '../i18n';
import {CIRCUIT_IDS, type CircuitId} from '../config/circuits';
import {
  DEPTHS,
  RelayError,
  birthRangeForAge,
  complexesWithoutBuildings,
  roadSearches,
  PLACES_PER_VIEW,
  readPlacesUntil,
  pageCount,
  placeOptions,
  regionLabel,
  type BirthRange,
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
import {cardColor, cardPlain, regionName} from '../ui/describe';
import {DateField, ymdToDate} from '../ui/DateField';
import {TAB_SCROLL_BOTTOM, colors} from '../ui/theme';

/** The age conditions offered for an in-app proof, the same as the demo page's. */
export const AGE_PRESETS = [
  {key: 'adult', ages: {minAge: 19}},
  {key: 'minor', ages: {maxAge: 18}},
  {key: 'twenties', ages: {minAge: 20, maxAge: 29}},
  {key: 'thirties', ages: {minAge: 30, maxAge: 39}},
  {key: 'forties', ages: {minAge: 40, maxAge: 49}},
  {key: 'upTo20s', ages: {maxAge: 29}},
  {key: 'upTo30s', ages: {maxAge: 39}},
  {key: 'senior', ages: {minAge: 65}},
] as const;
export type AgePresetKey = (typeof AGE_PRESETS)[number]['key'];

/** Up to this many places in one region request (the SDK's MAX_REGIONS). */
export const MAX_PLACES = 16;
/** How far a sideways swipe on the results must travel to turn them. */
const SWIPE_DISTANCE = 50;

const dots = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;

/** Who a birth range admits, as one line. */
export function admitsText(range: BirthRange): string {
  const t = i18n.t.bind(i18n);
  const {birthFrom: from, birthTo: to} = range;
  if (from !== undefined && to !== undefined) return t('proofs.admits.between', {from: dots(from), to: dots(to)});
  if (to !== undefined) return t('proofs.admits.before', {date: dots(to)});
  if (from !== undefined) return t('proofs.admits.after', {date: dots(from)});
  return t('proofs.admits.none');
}

/** The first day a birth range may name (the SDK refuses earlier). */
const FIRST_BIRTH_DAY = new Date(1900, 0, 1);

/** Why a hand-set birth range cannot be asked for, or null when it can. */
export function birthRangeProblem(range: BirthRange): 'none' | 'order' | null {
  if (range.birthFrom === undefined && range.birthTo === undefined) return 'none';
  if (range.birthFrom !== undefined && range.birthTo !== undefined && range.birthFrom > range.birthTo) return 'order';
  return null;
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
  // A preset fills both ends; changing an end by hand leaves no preset chosen.
  const [agePreset, setAgePreset] = useState<AgePresetKey | null>('adult');
  const [ageRange, setAgeRange] = useState<BirthRange>(() => birthRangeForAge({minAge: 19}, new Date()));
  const ageProblem = birthRangeProblem(ageRange);
  const choosePreset = (key: AgePresetKey) => {
    setAgePreset(key);
    setAgeRange(birthRangeForAge(AGE_PRESETS.find((p) => p.key === key)!.ages, new Date()));
  };
  const setEnd = (end: 'birthFrom' | 'birthTo', ymd: string | undefined) => {
    setAgePreset(null);
    const next: BirthRange = {...ageRange};
    if (ymd === undefined) delete next[end];
    else next[end] = ymd;
    setAgeRange(next);
  };
  const today = new Date();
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
                    {AGE_PRESETS.map((p) => (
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
                  <View style={styles.dates}>
                    <DateField
                      label={t('proofs.birthFrom')}
                      value={ageRange.birthFrom}
                      onChange={(ymd) => setEnd('birthFrom', ymd)}
                      minimum={FIRST_BIRTH_DAY}
                      maximum={today}
                      start={ageRange.birthTo === undefined ? new Date(today.getFullYear() - 30, 0, 1) : ymdToDate(ageRange.birthTo)}
                      testID="proofs-birth-from"
                    />
                    <Txt size={15} color={colors.muted}>
                      ~
                    </Txt>
                    <DateField
                      label={t('proofs.birthTo')}
                      value={ageRange.birthTo}
                      onChange={(ymd) => setEnd('birthTo', ymd)}
                      minimum={FIRST_BIRTH_DAY}
                      maximum={today}
                      start={ageRange.birthFrom === undefined ? today : ymdToDate(ageRange.birthFrom)}
                      testID="proofs-birth-to"
                    />
                  </View>
                  <Txt weight="semibold" size={13} color={ageProblem === null ? colors.ink : colors.red} testID="proofs-age-admits">
                    {ageProblem === 'order' ? t('proofs.birthOrder') : admitsText(ageRange)}
                  </Txt>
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
                  disabled={(circuit === 'mdl_kr_region' && places.length === 0) || (circuit === 'mdl_kr_age' && ageProblem !== null)}
                  testID={`proofs-try-${circuit}`}
                  onPress={() => {
                    if (starting !== null) return;
                    if (circuit === 'mdl_kr_ownership') void startInApp({circuitId: circuit});
                    // International age today, as a birth-date range (the circuit reads no clock).
                    else if (circuit === 'mdl_kr_age') void startInApp({circuitId: circuit, ...ageRange});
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
  dates: {flexDirection: 'row', alignItems: 'center', gap: 8},
  roadChip: {paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  flex: {flex: 1, minWidth: 140},
  option: {minHeight: 36, justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 12, backgroundColor: colors.paper},
  optionOn: {backgroundColor: colors.blue, borderColor: colors.blue},
});
