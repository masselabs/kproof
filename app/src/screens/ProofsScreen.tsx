import React, {useCallback, useEffect, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useTranslation} from 'react-i18next';
import i18n from '../i18n';
import {CIRCUIT_IDS, type CircuitId} from '../config/circuits';
import {
  DEPTHS,
  RelayError,
  birthRangeForAge,
  pageCount,
  pageNumbers,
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

const dots = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;

/** Who a birth range admits, as one line. */
export function admitsText(range: BirthRange): string {
  const t = i18n.t.bind(i18n);
  const {birthFrom: from, birthTo: to} = range;
  if (from !== undefined && to !== undefined) return t('proofs.admits.between', {from: dots(from), to: dots(to)});
  if (to !== undefined) return t('proofs.admits.before', {date: dots(to)});
  if (from !== undefined) return t('proofs.admits.after', {date: dots(from)});
  throw new Error('an age preset makes at least one end');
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
  const [agePreset, setAgePreset] = useState<AgePresetKey>('adult');
  const ageRange = birthRangeForAge(AGE_PRESETS.find((p) => p.key === agePreset)!.ages, new Date());
  // The region: how far to check, the places picked (fixed at that depth), and
  // the search. Nothing here is taken from the person's ID.
  const [depth, setDepth] = useState<Depth>('complex');
  const [places, setPlaces] = useState<RegionArea[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{word: string; page: number; pages: number; items: SearchItem[]} | null>(null);
  const [buildings, setBuildings] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const searchDeps = {environment: BUILD_ENV, fetchImpl: (url: string) => fetch(url)};

  const chooseDepth = (d: Depth) => {
    setDepth(d);
    setPlaces([]);
    setBuildings({});
  };
  const addPlace = (region: RegionArea) => {
    if (places.length >= MAX_PLACES) return;
    if (places.some((p) => regionLabel(p) === regionLabel(region))) return;
    setPlaces([...places, region]);
  };
  const runSearch = async (page: number) => {
    if (query.trim().length < 2 && page === 1) return;
    setSearching(true);
    try {
      const found = page === 1 ? await searchPlaces(searchDeps, query, depth) : await searchPage(searchDeps, results!.word, page);
      setResults({word: found.word, page, pages: pageCount(found.total), items: found.items});
    } catch (err) {
      const e = toAppError(err, 'E3009');
      session.showError(e.code, e.detail);
    } finally {
      setSearching(false);
    }
  };
  const options = results === null || depth === 'sido' ? [] : placeOptions(results.items, depth);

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
                        onPress={() => setAgePreset(p.key)}
                        hitSlop={{top: 4, bottom: 4}}
                        testID={`proofs-age-${p.key}`}
                        style={[styles.option, agePreset === p.key && styles.optionOn]}>
                        <Txt weight={agePreset === p.key ? 'bold' : 'regular'} size={13} color={agePreset === p.key ? colors.white : colors.ink}>
                          {t(`proofs.agePresets.${p.key}`)}
                        </Txt>
                      </Pressable>
                    ))}
                  </View>
                  <Txt weight="semibold" size={13} testID="proofs-age-admits">
                    {admitsText(ageRange)}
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
                          onSubmitEditing={() => void runSearch(1)}
                          placeholder={t('proofs.searchPlaceholder')}
                          placeholderTextColor={colors.muted}
                          returnKeyType="search"
                          autoCorrect={false}
                          maxLength={60}
                          style={styles.searchInput}
                          testID="proofs-search-input"
                        />
                        <OutlineButton label={t('proofs.search')} onPress={() => void runSearch(1)} disabled={searching || query.trim().length < 2} testID="proofs-search" />
                      </View>
                      {results === null ? null : options.length === 0 ? (
                        <Txt size={13} color={colors.muted}>
                          {results.items.length === 0 ? t('proofs.searchEmpty') : t('proofs.searchNone')}
                        </Txt>
                      ) : (
                        options.map((o) => (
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
                        ))
                      )}
                      {results !== null && results.pages > 1 ? (
                        <View style={styles.options}>
                          <OutlineButton label={t('proofs.prev')} onPress={() => void runSearch(results.page - 1)} disabled={searching || results.page <= 1} testID="proofs-page-prev" />
                          {pageNumbers(results.page, results.pages).map((n) => (
                            <Pressable
                              key={n}
                              accessibilityRole="button"
                              accessibilityState={{selected: n === results.page}}
                              onPress={() => void runSearch(n)}
                              testID={`proofs-page-${n}`}
                              style={[styles.option, n === results.page && styles.optionOn]}>
                              <Txt weight={n === results.page ? 'bold' : 'regular'} size={13} color={n === results.page ? colors.white : colors.ink}>
                                {String(n)}
                              </Txt>
                            </Pressable>
                          ))}
                          <OutlineButton label={t('proofs.next')} onPress={() => void runSearch(results.page + 1)} disabled={searching || results.page >= results.pages} testID="proofs-page-next" />
                        </View>
                      ) : null}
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
                  disabled={circuit === 'mdl_kr_region' && places.length === 0}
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
  flex: {flex: 1, minWidth: 140},
  option: {minHeight: 36, justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 12, backgroundColor: colors.paper},
  optionOn: {backgroundColor: colors.blue, borderColor: colors.blue},
});
