import React, {useRef, useState} from 'react';
import {ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import Svg, {Circle, Path} from 'react-native-svg';
import {useTranslation} from 'react-i18next';
import i18n from '../i18n';
import {CARD_ORDER, type CardTypeKey} from '../config/cardTypes';
import {CIRCUIT_IDS} from '../config/circuits';
import {currentEnv} from '../config/buildEnv';
import type {StoredCard} from '../services/importCard';
import {session, useSession} from '../state/session';
import {toAppError} from '../errors';
import {keychain} from '../services/keychainAdapter';
import {withoutCard, writeVault} from '../services/vault';
import {cardStatusState} from '../services/statusRefresh';
import {statusCheck} from '../app/deps';
import type {RootStackParamList} from '../navigation/types';
import {Chip, ConfirmSheet, DestructiveButton, Icon, InlineButton, Panel, PrimaryButton, Txt, Wordmark} from '../ui/components';
import {birthDots, cardColor, cardName, cardShort, dateDots, maskName} from '../ui/describe';
import {photoUri} from '../ui/photo';
import {signatureLines} from '../ui/signature';
import {TAB_SCROLL_BOTTOM, colors} from '../ui/theme';

type Nav = NativeStackNavigationProp<RootStackParamList>;

function facts(card: StoredCard): string[] {
  // Region needs an address on the card; the rest every card can prove.
  return CIRCUIT_IDS.filter((c) => c !== 'mdl_kr_region' || card.fields.address !== undefined).map((c) => i18n.t(`facts.${c}`));
}

function fieldRows(card: StoredCard, hidden: boolean): Array<{k: string; v: string}> {
  const f = card.fields;
  const rows: Array<{k: string; v: string}> = [
    {k: i18n.t('home.fieldName'), v: hidden ? maskName(f.name) : f.name},
    {k: i18n.t('home.fieldBirth'), v: hidden ? '••••.••.••' : birthDots(f.birth)},
  ];
  if (f.address !== undefined) rows.push({k: i18n.t('home.fieldAddress'), v: hidden ? '••••' : f.address});
  return rows;
}

export function HomeScreen() {
  const {t} = useTranslation();
  const nav = useNavigation<Nav>();
  const vault = useSession((s) => s.vault);
  const cards = CARD_ORDER.map((k) => vault?.cards.find((c) => c.type === k)).filter((c): c is StoredCard => c !== undefined);
  const [front, setFront] = useState<CardTypeKey | null>(null);
  const [hidden, setHidden] = useState(true);
  const [factsOpen, setFactsOpen] = useState(false);
  const [removing, setRemoving] = useState<CardTypeKey | null>(null);
  const demoUrl = currentEnv().demoUrl;

  // A second tap on confirm, before the sheet has closed, must not remove twice.
  const removingNow = useRef(false);

  const remove = async () => {
    const type = removing;
    setRemoving(null);
    if (type === null || removingNow.current) return;
    removingNow.current = true;
    try {
      // Written into the vault the person has unlocked; the in-memory copy follows the stored one.
      const current = await session.whenUnlocked();
      const next = withoutCard(current, type);
      await writeVault(keychain, next);
      session.setVault(next);
      setFront(null);
    } catch (err) {
      const e = toAppError(err, 'E5001');
      session.showError(e.code, e.detail);
    } finally {
      removingNow.current = false;
    }
  };

  const frontCard = cards.find((c) => c.type === front) ?? cards[0];
  const statusChecking = useSession((s) => s.statusCheck.checking);
  // A card without credential ids never gets a statement; a proof tells the person to import it again (E2008).
  const frontState = frontCard === undefined ? null : cardStatusState(frontCard, Date.now());

  return (
    <SafeAreaView style={styles.root} edges={['top']} testID="home-screen">
      <View style={styles.header}>
        <Wordmark width={104} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('home.addCard')}
          style={styles.round}
          onPress={() => nav.navigate('AddId')}
          testID="add-card">
          <Icon name="plus" size={20} />
        </Pressable>
      </View>

      {frontCard === undefined ? (
        <View style={styles.empty}>
          <Txt weight="bold" size={20}>
            {t('home.emptyTitle')}
          </Txt>
          <Txt size={15} color={colors.muted}>
            {t('home.emptyBody')}
          </Txt>
          <PrimaryButton label={t('home.addCard')} onPress={() => nav.navigate('AddId')} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scroll}>
          <Panel style={styles.facts}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t('home.factsTitle')} ${t('home.factsCount', {count: facts(frontCard).length})}`}
              accessibilityHint={factsOpen ? t('home.collapse') : t('home.expand')}
              accessibilityState={{expanded: factsOpen}}
              style={styles.factsHead}
              onPress={() => setFactsOpen(!factsOpen)}
              testID="facts-toggle">
              <Txt weight="bold" size={15} style={styles.flex}>
                {t('home.factsTitle')} <Txt weight="bold" size={15} color={colors.blue}>{t('home.factsCount', {count: facts(frontCard).length})}</Txt>
              </Txt>
              <View style={[styles.chevron, factsOpen && styles.chevronOpen]}>
                <Icon name="chevronDown" size={20} color={colors.blue} />
              </View>
            </Pressable>
            {factsOpen ? (
              <View style={styles.chips}>
                {facts(frontCard).map((f) => (
                  <Chip key={f} label={f} tone="blue" />
                ))}
              </View>
            ) : null}
            {factsOpen && demoUrl !== null ? (
              <View style={styles.demo}>
                <InlineButton label={t('home.demo')} onPress={() => nav.navigate('Demo')} testID="open-demo" />
              </View>
            ) : null}
          </Panel>

          <View>
            {cards
              .filter((c) => c.type !== frontCard.type)
              .map((c) => (
                <Pressable
                  key={c.type}
                  accessibilityRole="button"
                  onPress={() => setFront(c.type)}
                  style={[styles.tab, {backgroundColor: cardColor(c.type)}]}>
                  <Txt weight="bold" size={15} color={colors.white}>
                    {cardName(c.type)}
                  </Txt>
                  <Txt weight="semibold" size={12} color={colors.white}>
                    {cardShort(c.type)}
                  </Txt>
                </Pressable>
              ))}
            <View style={styles.card}>
              <View style={[styles.cardHead, {backgroundColor: cardColor(frontCard.type)}]}>
                <Txt weight="bold" size={17} color={colors.white}>
                  {cardName(frontCard.type)}
                </Txt>
              </View>
              <View style={styles.cardBody}>
                <View style={styles.photo}>
                  {/* The ID's own photo when it carried one; hidden with the other details. */}
                  {!hidden && photoUri(frontCard.fields.photo) !== null ? (
                    <Image source={{uri: photoUri(frontCard.fields.photo)!}} style={styles.photoImage} resizeMode="cover" testID="card-photo" />
                  ) : (
                    <Svg width={76} height={92} viewBox="0 0 88 104" testID="card-photo-placeholder">
                      <Circle cx={44} cy={38} r={22} fill={colors.photoInk} />
                      <Path d="M4 104c2-24 18-38 40-38s38 14 40 38z" fill={colors.photoInk} />
                    </Svg>
                  )}
                </View>
                <View style={styles.fields}>
                  {fieldRows(frontCard, hidden).map((r) => (
                    <View key={r.k}>
                      <Txt size={12} color={colors.muted}>
                        {r.k}
                      </Txt>
                      <Txt weight="bold" size={16}>
                        {r.v}
                      </Txt>
                    </View>
                  ))}
                </View>
              </View>
              <View style={styles.cardFoot}>
                <Txt size={12} color={colors.muted}>
                  {t('home.receivedFrom', {date: dateDots(frontCard.importedAt)})}
                </Txt>
                {frontState === 'expired' && statusChecking && (
                  <View style={styles.statusRow} testID="card-status-checking">
                    <ActivityIndicator size="small" color={colors.blue} />
                    <Txt size={13} color={colors.muted}>
                      {t('home.statusChecking')}
                    </Txt>
                  </View>
                )}
                {frontState === 'expired' && !statusChecking && (
                  <View style={styles.statusRow} testID="card-status-needed">
                    <Txt weight="bold" size={13} color={colors.red} style={styles.flex}>
                      {t('home.statusNeeded')}
                    </Txt>
                    <InlineButton label={t('home.statusRetry')} onPress={() => void statusCheck.run('retry')} testID="card-status-retry" />
                  </View>
                )}
                {signatureLines(t, frontCard.issuerSignature).map((line) => (
                  <Txt key={line} size={12} color={colors.muted} testID="card-signature">
                    {line}
                  </Txt>
                ))}
              </View>
            </View>
          </View>

          <View style={styles.actions}>
            <InlineButton label={hidden ? t('home.show') : t('home.hide')} onPress={() => setHidden(!hidden)} style={styles.flex} testID="toggle-details" />
            <InlineButton label={t('home.prove')} variant="filled" onPress={() => nav.navigate('Tabs', {screen: 'Proofs'})} style={styles.flex} testID="prove" />
          </View>

          {/* Kept apart from the card's everyday actions, at the foot of the screen. */}
          <View style={styles.spacer} />
          <DestructiveButton label={t('home.remove')} onPress={() => setRemoving(frontCard.type)} testID="remove-card" />
        </ScrollView>
      )}

      <ConfirmSheet
        visible={removing !== null}
        title={removing === null ? '' : t('home.removeTitle', {card: cardName(removing)})}
        body={t('home.removeBody')}
        confirmLabel={t('home.removeConfirm')}
        cancelLabel={t('home.removeCancel')}
        onConfirm={remove}
        onCancel={() => setRemoving(null)}
        testID="remove-sheet"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  statusRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4},
  root: {flex: 1, backgroundColor: colors.paper},
  header: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 12},
  round: {
    width: 44,
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: {padding: 24, gap: 12},
  scroll: {flexGrow: 1, paddingHorizontal: 16, paddingBottom: TAB_SCROLL_BOTTOM, gap: 16},
  facts: {},
  factsHead: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, gap: 8},
  chevron: {width: 24, height: 24, alignItems: 'center', justifyContent: 'center'},
  chevronOpen: {transform: [{rotate: '180deg'}]},
  demo: {paddingHorizontal: 16, paddingBottom: 16},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingBottom: 16},
  tab: {
    height: 52,
    marginBottom: -10,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 12,
  },
  card: {
    borderRadius: 14,
    backgroundColor: colors.card,
    overflow: 'hidden',
    shadowColor: '#10204B',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 8},
    elevation: 4,
  },
  cardHead: {paddingHorizontal: 18, paddingVertical: 14},
  cardBody: {flexDirection: 'row', gap: 16, padding: 18},
  photo: {
    width: 88,
    height: 112,
    borderRadius: 8,
    backgroundColor: colors.photo,
    alignItems: 'center',
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  photoImage: {width: '100%', height: '100%'},
  fields: {flex: 1, gap: 8},
  cardFoot: {borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: 18, paddingVertical: 10},
  actions: {flexDirection: 'row', gap: 10},
  flex: {flex: 1},
  // With the gaps either side, at least 48pt between the card's actions and the remove button; more when the screen has room.
  spacer: {flexGrow: 1, minHeight: 16},
});
