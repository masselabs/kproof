import React, {useRef, useState} from 'react';
import {ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {RootStackParamList} from '../navigation/types';
import {useTranslation} from 'react-i18next';
import type {CardTypeKey} from '../config/cardTypes';
import {currentEnv} from '../config/buildEnv';
import {importableCards} from '../config/env';
import {idImportDeps, statusCheck, writeReauth} from '../app/deps';
import {toAppError} from '../errors';
import {CardMismatchError} from '../services/importCard';
import {keychain} from '../services/keychainAdapter';
import {runIdImport} from '../services/idImport';
import {withCard, writeVault} from '../services/vault';
import {session, useSession} from '../state/session';
import {Icon, PrimaryButton, TextButton, Txt, useSheetBottomPadding} from '../ui/components';
import {cardColor, cardName} from '../ui/describe';
import {colors} from '../ui/theme';

export const IMPORT_TIMEOUT_MS = 180_000;

export function AddIdScreen() {
  const {t} = useTranslation();
  const sheetPadding = useSheetBottomPadding();
  const nav = useNavigation();
  const vault = useSession((s) => s.vault);
  const [running, setRunning] = useState(false);
  // Opened to import a stored card again (request screen, importAgain): that
  // type is offered and chosen; the import replaces the stored card.
  const replace = useRoute<RouteProp<RootStackParamList, 'AddId'>>().params?.replace ?? null;
  const [choice, setChoice] = useState<CardTypeKey | null>(replace);
  const abort = useRef<AbortController | null>(null);
  // Only card types this environment has a service code for are offered. A
  // type already in the vault is shown but cannot be picked: replacing it
  // means deleting it first, so a stored card never changes by accident.
  const offered = importableCards(currentEnv().idImport);
  const added = (key: CardTypeKey) => key !== replace && vault?.cards.some((c) => c.type === key) === true;
  const allAdded = offered.every(added);
  // A pick made before that type arrived in the vault no longer counts.
  const picked = choice !== null && !added(choice) ? choice : null;

  const start = async () => {
    if (picked === null) return;
    const requested = picked;
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    try {
      const card = await runIdImport(idImportDeps(), {
        expected: requested,
        signal: controller.signal,
        timeoutMs: IMPORT_TIMEOUT_MS,
      });
      // The person may have been away long enough for the app to lock; the
      // card is written only into the vault they unlock again.
      const current = await session.whenUnlocked();
      const next = withCard(current, card);
      await writeVault(keychain, next, writeReauth());
      session.setVault(next);
      // The new card's first status statement, so it can prove straight away.
      void statusCheck.run('import');
      nav.goBack();
    } catch (err) {
      if (err instanceof CardMismatchError) {
        session.showError('E6007', t('addId.mismatch', {chose: cardName(err.chose), received: cardName(err.received), detail: err.detail}));
      } else {
        const e = toAppError(err, 'E6001');
        session.showError(e.code, e.detail);
      }
    } finally {
      abort.current = null;
      setRunning(false);
    }
  };

  const cancel = () => abort.current?.abort();

  return (
    <SafeAreaView style={styles.root} testID="addid-screen">
      <ScrollView contentContainerStyle={styles.scroll}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('addId.back')} style={styles.back} onPress={() => nav.goBack()}>
          <Icon name="back" />
        </Pressable>
        <Txt weight="bold" size={26} style={styles.title}>
          {t('addId.title')}
        </Txt>
        <Txt size={15} color={colors.muted}>
          {t('addId.intro')}
        </Txt>
        <Txt weight="bold" size={13} color={colors.muted}>
          {t('addId.pick')}
        </Txt>
        {offered.map((key) => {
          const selected = picked === key;
          const has = added(key);
          const note = has ? t('addId.already') : t('addId.sourceApp');
          const off = running || has;
          return (
            <Pressable
              key={key}
              testID={`addid-choice-${key}`}
              accessibilityRole="radio"
              accessibilityState={{selected, disabled: off}}
              disabled={off}
              onPress={() => {
                if (!off) setChoice(key);
              }}
              style={[styles.option, selected && styles.optionSelected, has && styles.optionAdded]}>
              <View style={[styles.swatch, {backgroundColor: cardColor(key)}]} />
              <View style={styles.flex}>
                <Txt weight="bold" size={15}>
                  {cardName(key)}
                </Txt>
                <Txt size={12} color={colors.muted}>
                  {note}
                </Txt>
              </View>
              <Icon name={selected || has ? 'check' : 'dot'} size={20} color={selected ? colors.blue : colors.line} />
            </Pressable>
          );
        })}
        <Txt size={13} color={colors.ink}>
          {t('addId.representative')}
        </Txt>
        <View style={styles.steps}>
          {t('addId.steps', {returnObjects: true}).map((s, i) => (
            <Txt key={s} size={14} color={colors.muted}>
              {`${i + 1}. ${s}`}
            </Txt>
          ))}
        </View>
      </ScrollView>
      <View style={styles.footer}>
        <PrimaryButton
          label={picked !== null ? t('addId.open') : allAdded ? t('addId.allAdded') : t('addId.pickFirst')}
          onPress={start}
          disabled={picked === null || running}
        />
      </View>

      <Modal transparent visible={running} animationType="fade" onRequestClose={cancel}>
        <View style={styles.scrim}>
          <View style={[styles.sheet, {paddingBottom: sheetPadding}]} testID="addid-waiting">
            <ActivityIndicator size="large" color={colors.blue} />
            <Txt weight="bold" size={18} style={styles.center}>
              {t('addId.waiting')}
            </Txt>
            <Txt size={14} color={colors.muted} style={styles.center}>
              {t('addId.waitingNote')}
            </Txt>
            <TextButton label={t('addId.cancel')} onPress={cancel} />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.paper},
  scroll: {padding: 20, gap: 12},
  back: {width: 44, height: 44, justifyContent: 'center'},
  title: {lineHeight: 36},
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
  },
  optionSelected: {borderColor: colors.blue, borderWidth: 2},
  optionAdded: {opacity: 0.55},
  swatch: {width: 36, height: 24, borderRadius: 4},
  flex: {flex: 1},
  steps: {gap: 6, marginTop: 4},
  footer: {paddingHorizontal: 20, paddingBottom: 8, gap: 4},
  center: {textAlign: 'center'},
  scrim: {flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end'},
  sheet: {backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24, paddingBottom: 40, gap: 12},
});
