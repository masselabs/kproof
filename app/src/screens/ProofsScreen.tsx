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
  MAX_TEXT_LENGTH,
  PLACE_TEXT,
  PRESETS,
  RelayError,
  InputError,
  SI_DO,
  SWIPE_DISTANCE,
  activePreset,
  applyPreset,
  formPreview,
  formRequest,
  formText,
  labelOf,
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
import {IN_APP_SCOPE, createInAppRequest, type InAppAsk} from '../services/inAppProof';
import {searchPage, searchPlaces} from '../services/placeSearch';
import {initialCard, nextCard, readPrefs, writePrefs, type CardPrefs} from '../state/prefs';
import {session, useSession} from '../state/session';
import {Icon, OutlineButton, Panel, Txt} from '../ui/components';
import {cardColor, cardPlain, conditionLines, regionName} from '../ui/describe';
import {ConditionEditor} from '../ui/ConditionEditor';
import {TAB_SCROLL_BOTTOM, colors} from '../ui/theme';

function relayErrorCode(err: unknown): AppError {
  // A value the request cannot carry (the scope typed on this tab, for one) is the request's fault, not the relay's.
  if (err instanceof InputError) return new AppError('E1005', `${err.field}: ${err.problem}`);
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
  // One question at a time, as on the demo page: its settings, then the request card.
  const [selected, setSelected] = useState<CircuitId>('mdl_kr_age');
  // The scope, as the demo page's folded field: the nullifiers follow it.
  const [scope, setScope] = useState(IN_APP_SCOPE);
  const [scopeOpen, setScopeOpen] = useState(false);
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

  const card = initialCard(prefs, selected, imported);
  const tryDisabled = scope.trim() === '' || (selected === 'mdl_kr_region' && places.length === 0) || (selected === 'mdl_kr_age' && !age.ok);
  const tryNow = () => {
    if (starting !== null || card === null || scope.trim() === '') return;
    if (selected === 'mdl_kr_ownership') void startInApp({scope, circuitId: selected});
    // International age today, as a birth-date range (the circuit reads no clock).
    else if (selected === 'mdl_kr_age') {
      if (!age.ok) session.showError('E1005', age.problems.join(' '));
      else void startInApp({scope, circuitId: selected, label: age.label, conditions: age.conditions});
    } else if (places.length === 0) session.showError('E1005', 'add a place first');
    else void startInApp({scope, circuitId: selected, regions: places});
  };
  const typedTitle = labelOf(ageForm, lang).trim();

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.head}>
          <Txt weight="bold" size={28}>
            {t('proofs.title')}
          </Txt>
          <Txt size={14} color={colors.muted}>
            {t('proofs.intro')}
          </Txt>
        </View>

        <View style={styles.choices} accessibilityRole="radiogroup">
          {CIRCUIT_IDS.map((circuit) => {
            const on = circuit === selected;
            return (
              <Pressable
                key={circuit}
                accessibilityRole="radio"
                accessibilityState={{selected: on}}
                onPress={() => setSelected(circuit)}
                testID={`proofs-choose-${circuit}`}
                style={({pressed}) => [styles.choice, on && styles.choiceOn, {opacity: pressed ? 0.8 : 1}]}>
                <Txt weight="bold" size={15} color={on ? colors.blue : colors.ink}>
                  {t(`facts.${circuit}`)}
                </Txt>
                <Txt size={12} color={colors.muted}>
                  {t(`proofs.ask.${circuit}`)}
                </Txt>
              </Pressable>
            );
          })}
        </View>

        {selected === 'mdl_kr_age' ? (
          <Panel style={styles.builder}>
            <View style={styles.labelBox}>
              <Txt weight="bold" size={16}>
                {T.ui.labelTitle}
              </Txt>
              <TextInput
                value={labelOf(ageForm, lang)}
                onChangeText={(text) => changeAge(typeLabel(ageForm, text))}
                maxLength={MAX_LABEL_LENGTH}
                placeholder={T.ui.labelPlaceholder}
                placeholderTextColor={colors.faint}
                style={[styles.searchInput, styles.titleInput]}
                testID="proofs-age-label"
              />
            </View>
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
            {agePreview.problems.length === 0 ? null : (
              <View style={styles.previewGroup} testID="proofs-age-problems">
                {agePreview.problems.map((p, i) => (
                  <Txt key={i} weight="semibold" size={13} color={colors.red} testID="proofs-age-problem">
                    {p}
                  </Txt>
                ))}
              </View>
            )}
          </Panel>
        ) : null}

        {selected === 'mdl_kr_region' ? (
          <Panel style={styles.builder}>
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
          </Panel>
        ) : null}

        <Panel style={styles.scopePanel}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{expanded: scopeOpen}}
            onPress={() => setScopeOpen(!scopeOpen)}
            hitSlop={8}
            testID="proofs-scope-toggle"
            style={styles.scopeHead}>
            <Txt weight="semibold" size={14} style={styles.flexShrink}>
              {t('proofs.scope')}
            </Txt>
            <Txt size={13} color={colors.muted} numberOfLines={1} style={styles.scopeValue}>
              {scope}
            </Txt>
            <View style={scopeOpen ? styles.flipped : undefined}>
              <Icon name="chevronDown" size={16} color={colors.muted} />
            </View>
          </Pressable>
          {scopeOpen ? (
            <View style={styles.labelBox}>
              <TextInput
                value={scope}
                onChangeText={setScope}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={MAX_TEXT_LENGTH}
                style={[styles.searchInput, styles.titleInput]}
                testID="proofs-scope"
              />
              <Txt size={12} color={colors.muted}>
                {t('proofs.scopeHelp')}
              </Txt>
            </View>
          ) : null}
        </Panel>

        {/* The request as it will be asked: the one bold surface on the tab. */}
        <View style={styles.ticket} testID="proofs-ticket">
          <View style={styles.ticketStripe}>
            <View style={[styles.stripeHalf, {backgroundColor: colors.red}]} />
            <View style={[styles.stripeHalf, {backgroundColor: colors.blue}]} />
          </View>
          <Txt size={13} color={colors.onNight}>
            {t('proofs.requestKicker')}
          </Txt>
          {selected === 'mdl_kr_age' ? (
            <Txt weight="bold" size={22} color={typedTitle === '' ? colors.onNight : colors.white} testID="proofs-ticket-title">
              {typedTitle === '' ? t('proofs.titleNeeded') : typedTitle}
            </Txt>
          ) : (
            <Txt weight="bold" size={22} color={colors.white} testID="proofs-ticket-title">
              {t(`facts.${selected}`)}
            </Txt>
          )}
          {selected === 'mdl_kr_age' && agePreview.conditions !== null ? (
            <View style={styles.ticketBox} testID="proofs-age-preview">
              {conditionLines(agePreview.conditions).map((lines, g) => (
                <View key={g} style={styles.previewGroup}>
                  {g > 0 ? (
                    <View style={styles.orChip}>
                      <Txt weight="bold" size={12} color={colors.white}>
                        {T.ui.or}
                      </Txt>
                    </View>
                  ) : null}
                  {lines.map((line, i) => (
                    <Txt key={i} weight="semibold" size={14} color={colors.white} testID="proofs-age-line">
                      {i === 0 ? '• ' : `${T.ui.and} `}
                      {line}
                    </Txt>
                  ))}
                </View>
              ))}
            </View>
          ) : null}
          {selected === 'mdl_kr_ownership' ? (
            <Txt size={14} color={colors.onNight}>
              {t('proofs.ask.mdl_kr_ownership')}
            </Txt>
          ) : null}
          {selected === 'mdl_kr_region' ? (
            places.length === 0 ? (
              <Txt size={14} color={colors.onNight}>
                {t('proofs.placesNeeded')}
              </Txt>
            ) : (
              <View style={styles.ticketBox}>
                {places.map((p) => (
                  <Txt key={regionLabel(p)} weight="semibold" size={14} color={colors.white}>
                    {'• '}
                    {regionLabel(p)}
                  </Txt>
                ))}
              </View>
            )
          ) : null}
          <View style={styles.ticketRule} />
          <View style={styles.ticketCardRow}>
            <Txt size={13} color={colors.onNight} style={styles.flexShrink}>
              {t('proofs.withCard')}
            </Txt>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{disabled: card === null}}
              style={({pressed}) => [styles.picker, {opacity: pressed ? 0.7 : 1}]}
              hitSlop={{top: 4, bottom: 4}}
              onPress={() => cycle(selected)}
              disabled={card === null}
              testID={`proofs-card-${selected}`}>
              <View style={[styles.swatch, {backgroundColor: card === null ? colors.faint : cardColor(card)}]} />
              <Txt weight="semibold" size={13} color={colors.white} style={styles.pickerLabel} numberOfLines={1}>
                {card === null ? t('proofs.noCard') : cardPlain(card)}
              </Txt>
              {card === null || imported.length < 2 ? null : <Icon name="chevronDown" size={14} color={colors.onNight} />}
            </Pressable>
          </View>
          <View style={styles.ticketCardRow}>
            <Txt size={13} color={colors.onNight} style={styles.flexShrink}>
              {t('proofs.scope')}
            </Txt>
            <Txt weight="semibold" size={13} color={colors.white} numberOfLines={1} style={styles.scopeValue} testID="proofs-ticket-scope">
              {scope}
            </Txt>
          </View>
          <Txt size={12} color={colors.onNight}>
            {t(`proofs.withheld.${selected}`)}
          </Txt>
          {card === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{disabled: tryDisabled}}
              disabled={tryDisabled}
              onPress={tryNow}
              testID={`proofs-try-${selected}`}
              style={({pressed}) => [styles.tryButton, {opacity: tryDisabled ? 0.45 : pressed ? 0.85 : 1}]}>
              <Txt weight="bold" size={16} color={colors.night}>
                {starting === selected ? t('proofs.starting') : t('proofs.tryInApp')}
              </Txt>
            </Pressable>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.paper},
  scroll: {padding: 16, paddingTop: 12, paddingBottom: TAB_SCROLL_BOTTOM, gap: 14},
  head: {gap: 4, marginBottom: 2},
  choices: {flexDirection: 'row', gap: 8},
  choice: {flex: 1, minHeight: 84, padding: 12, gap: 4, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card},
  choiceOn: {borderColor: colors.blue, backgroundColor: colors.blueTint},
  builder: {padding: 16, gap: 12},
  titleInput: {flex: 0, minHeight: 48, fontSize: 17},
  ticket: {borderRadius: 20, backgroundColor: colors.night, padding: 20, paddingTop: 24, gap: 10, overflow: 'hidden'},
  ticketStripe: {position: 'absolute', top: 0, left: 0, right: 0, height: 5, flexDirection: 'row'},
  stripeHalf: {flex: 1},
  ticketBox: {gap: 6, padding: 12, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.08)'},
  orChip: {alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 2, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.14)', marginVertical: 2},
  ticketRule: {height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.2)', marginTop: 4},
  ticketCardRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap'},
  tryButton: {marginTop: 6, minHeight: 52, borderRadius: 999, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center'},
  flexShrink: {flexShrink: 1},
  scopePanel: {padding: 16, gap: 10},
  flipped: {transform: [{rotate: '180deg'}]},
  scopeHead: {flexDirection: 'row', alignItems: 'center', gap: 8},
  scopeValue: {flex: 1, textAlign: 'right'},
  picker: {
    minHeight: 36,
    maxWidth: '100%',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    borderRadius: 999,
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
  previewGroup: {gap: 4},
  roadChip: {paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  flex: {flex: 1, minWidth: 140},
  option: {minHeight: 36, justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 12, backgroundColor: colors.paper},
  optionOn: {backgroundColor: colors.blue, borderColor: colors.blue},
});
