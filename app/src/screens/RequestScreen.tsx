import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useTranslation} from 'react-i18next';
import type {CardTypeKey} from '../config/cardTypes';
import {answerFlowDeps, kv} from '../app/deps';
import {isUnmetCondition, requestFeasibility} from '../domain/predicates';
import {currentEnv} from '../config/buildEnv';
import {importableCards} from '../config/env';
import {identityGate} from '../domain/identityStatement';
import {decline} from '../services/answerFlow';
import {returnDeps} from '../services/returnAdapter';
import {returnAfterAnswer} from '../services/returnToRequester';
import {outcomeErrorCode} from '../services/relayAnswer';
import {initialCard, readPrefs} from '../state/prefs';
import {session, useSession} from '../state/session';
import type {RootStackParamList} from '../navigation/types';
import {Chip, Icon, Panel, PrimaryButton, Symbol, TextButton, Txt} from '../ui/components';
import {biometryLabel, cannotText, cardColor, cardName, conditionLines, factText, questionText, serviceName} from '../ui/describe';
import {colors} from '../ui/theme';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** kproof-server answers `expired` 280 s after the request was created (REQUEST_DEADLINE_MS). */
export const RELAY_DEADLINE_MS = 280_000;

export function RequestScreen() {
  const {t} = useTranslation();
  const nav = useNavigation<Nav>();
  const request = useSession((s) => s.pendingRequest);
  const vault = useSession((s) => s.vault);
  const security = useSession((s) => s.security);
  const imported = (vault?.cards ?? []).map((c) => c.type);
  const [card, setCard] = useState<CardTypeKey | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  // A double tap on approve opens one proving screen; set synchronously, cleared when this screen is shown again.
  const approving = useRef(false);
  useFocusEffect(
    useCallback(() => {
      approving.current = false;
    }, []),
  );

  // The card types seen by the previous run below, so a type that arrives
  // while this request is open (imported from here) becomes the one used.
  const seen = useRef<{requestId: string; types: readonly CardTypeKey[]} | null>(null);
  useEffect(() => {
    if (!request) return;
    const before = seen.current?.requestId === request.requestId ? seen.current.types : null;
    seen.current = {requestId: request.requestId, types: imported};
    const arrived = before === null ? undefined : imported.find((k) => !before.includes(k));
    if (arrived !== undefined) {
      setCard(arrived);
      return;
    }
    readPrefs(kv)
      .catch(() => ({}))
      .then((prefs) => setCard(initialCard(prefs, request.circuitId, imported)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.requestId, imported.join(',')]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!request) return <View style={styles.root} />;

  const remainingMs = Date.parse(request.createdAt) + RELAY_DEADLINE_MS - now;
  const remaining = Math.max(0, Math.floor(remainingMs / 1000));
  const stored = card === null ? undefined : vault?.cards.find((c) => c.type === card);
  const gate = stored === undefined ? null : identityGate(vault?.identity, stored.fields, now, answerFlowDeps.identityOrigin);
  const checked = stored === undefined || gate === null ? null : requestFeasibility(stored, answerFlowDeps.importOrigin, request.inputs);
  // The request's condition is the circuit's to decide while proving (and the
  // service is told if it is not met); only a step the person still has to
  // take -- importing this card again -- holds the approve button here.
  const blocked = checked !== null && !checked.ok && !isUnmetCondition(checked) ? checked : null;
  // Card types this environment can import that are not on the phone yet.
  const importable = importableCards(currentEnv().idImport).filter((k) => !imported.includes(k));

  const onDecline = async (reason: string) => {
    setBusy(true);
    const outcome = await decline(answerFlowDeps, request, reason, card ?? undefined);
    setBusy(false);
    const code = outcomeErrorCode(outcome);
    // A decline that did not reach the relay is still a decline; the person learns it did not arrive.
    if (code !== null && code !== 'E1007') session.showError(code, `decline: ${outcome.kind}`);
    session.setPendingRequest(null);
    nav.navigate('Tabs', {screen: 'History'});
    // The service knows: back to the app that asked, unless a request that was
    // waiting is on screen now.
    if (outcome.kind === 'delivered' && session.get().pendingRequest === null) {
      void returnAfterAnswer(returnDeps, request, 'declined');
    }
  };

  const approveLabel =
    security?.kind === 'passcode'
      ? t('request.approvePasscode')
      : t('request.approve', {kind: biometryLabel(security?.kind === 'biometry' ? security.biometry : '')});

  return (
    <SafeAreaView style={styles.root} testID="request-screen">
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.topRow}>
          <Txt weight="bold" size={13} color={colors.red}>
            {t('request.badge')}
          </Txt>
          <Txt size={13} color={colors.muted}>
            {remaining > 0 ? t('request.remaining', {minutes: Math.floor(remaining / 60), seconds: String(remaining % 60).padStart(2, '0')}) : t('request.expiredBadge')}
          </Txt>
        </View>

        <View style={styles.who}>
          <View style={styles.whoIcon}>
            <Symbol size={24} />
          </View>
          <Txt weight="bold" size={17}>
            {serviceName(request.dappName)}
          </Txt>
        </View>

        <Txt weight="bold" size={28} style={styles.question}>
          {questionText(request.inputs)}
        </Txt>
        {request.inputs.circuitId === 'mdl_kr_age' ? (
          // Every condition the service sent, written out by the SDK: the
          // label above is the service's own words and may say less.
          <View style={styles.box} testID="request-conditions">
            <Txt weight="bold" size={14} color={colors.muted}>
              {t('request.conditionsTitle')}
            </Txt>
            {conditionLines(request.inputs.conditions).map((lines, g) => (
              <View key={g} style={styles.conditionGroup}>
                {g > 0 ? (
                  <Txt weight="bold" size={13} color={colors.blue} style={styles.conditionOr} testID="request-condition-or">
                    {t('request.conditionsOr')}
                  </Txt>
                ) : null}
                {lines.map((line, i) => (
                  <View key={i} style={styles.line}>
                    <Txt size={13} color={colors.muted} style={styles.conditionJoin}>
                      {i === 0 ? '•' : t('request.conditionsAnd')}
                    </Txt>
                    <Txt size={15} style={styles.flex} testID="request-condition-line">
                      {line}
                    </Txt>
                  </View>
                ))}
              </View>
            ))}
            <Txt size={13} color={colors.muted}>
              {t('request.conditionsNote')}
            </Txt>
          </View>
        ) : null}

        {card === null ? (
          <Panel style={styles.box}>
            <Txt weight="bold" size={16}>
              {t('request.noCardTitle')}
            </Txt>
            <Txt size={14} color={colors.muted}>
              {t('request.noCardBody')}
            </Txt>
          </Panel>
        ) : (
          <View style={styles.box}>
            <Txt weight="bold" size={14} color={colors.muted}>
              {t('request.chooseCard')}
            </Txt>
            {imported.map((k) => (
              <Pressable
                key={k}
                testID={`use-card-${k}`}
                accessibilityRole="radio"
                accessibilityState={{selected: k === card}}
                style={[styles.cardPick, k === card && styles.cardPickOn]}
                onPress={() => setCard(k)}>
                <View style={styles.cardPickLeft}>
                  <View style={[styles.cardSwatch, {backgroundColor: cardColor(k)}]} />
                  <Txt weight={k === card ? 'bold' : 'regular'} size={15}>
                    {t('request.useCard', {card: cardName(k)})}
                  </Txt>
                </View>
              </Pressable>
            ))}
            {importable.length > 0 ? (
              <TextButton testID="add-other-card" label={t('request.addOther')} color={colors.blue} onPress={() => nav.navigate('AddId')} />
            ) : null}
          </View>
        )}

        {blocked !== null ? (
          <Panel style={[styles.box, styles.warn]}>
            <Txt weight="bold" size={15} color={colors.red}>
              {t('request.reimportTitle')}
            </Txt>
            <Txt size={14}>{cannotText(blocked.why, request.inputs)}</Txt>
          </Panel>
        ) : null}

        <Panel style={styles.box}>
          <Txt weight="bold" size={14} color={colors.blue}>
            {t('request.sends')}
          </Txt>
          <View style={styles.line}>
            <Icon name="check" size={20} color={colors.blue} />
            <Txt size={15} style={styles.flex}>
              {factText(request.inputs)}
            </Txt>
          </View>
          <View style={styles.line}>
            <Icon name="check" size={20} color={colors.blue} />
            <View style={styles.flex}>
              <Txt size={15}>{t('request.sendsNullifier')}</Txt>
              <Txt size={13} color={colors.muted}>
                {t('request.sendsNullifierNote')}
              </Txt>
              {/* The scope the values are made for: the same person and scope always give the same values. */}
              <View style={styles.scopeChip}>
                <Txt size={12} color={colors.muted}>
                  {t('request.scope')}
                </Txt>
                <Txt weight="semibold" size={13} style={styles.flex} testID="request-scope">
                  {request.inputs.scope}
                </Txt>
              </View>
            </View>
          </View>
        </Panel>

        <Panel style={styles.box}>
          <Txt weight="bold" size={14} color={colors.muted}>
            {t('request.notSent')}
          </Txt>
          <View style={styles.chips}>
            {t('request.notSentItems', {returnObjects: true}).map((i) => (
              <Chip key={i} label={i} tone="grey" />
            ))}
          </View>
        </Panel>

        {request.message !== undefined ? (
          <Panel style={styles.box}>
            <Txt weight="bold" size={14} color={colors.muted}>
              {t('request.message')}
            </Txt>
            <Txt size={15}>{request.message}</Txt>
          </Panel>
        ) : null}
      </ScrollView>

      <View style={styles.footer}>
        {card === null ? (
          <PrimaryButton testID="go-add" label={t('request.goAdd')} onPress={() => nav.navigate('AddId')} />
        ) : blocked !== null && (blocked.why === 'importAgain' || blocked.why === 'noNullifierSource') ? (
          <PrimaryButton testID="reimport" label={t('request.reimport')} onPress={() => nav.navigate('AddId', {replace: card})} />
        ) : (
          <PrimaryButton
            testID="approve"
            label={approveLabel}
            icon={<Icon name="face" size={20} color={colors.white} />}
            disabled={busy || checked === null || blocked !== null}
            onPress={() => {
              if (approving.current) return;
              approving.current = true;
              // Phone identity verification first: none or expired -> verify, then prove; another person's -> refused.
              // approveAndProve checks the same again on the vault it re-reads.
              const current = gate === null ? null : identityGate(vault?.identity, stored!.fields, Date.now(), answerFlowDeps.identityOrigin);
              if (current?.kind === 'mismatch') {
                approving.current = false;
                session.showError('E7005', 'the phone identity verification names another person than this card');
                return;
              }
              if (current?.kind === 'needed') {
                nav.navigate('IdentityVerification', {proveWith: card, requestId: request.requestId});
                return;
              }
              session.startProving(request.requestId);
              nav.navigate('Proving', {card});
            }}
          />
        )}
        <TextButton testID="decline" label={t('request.decline')} onPress={() => onDecline('The person declined the request')} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  scopeChip: {flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.paper},
  root: {flex: 1, backgroundColor: colors.paper},
  scroll: {padding: 20, gap: 16},
  topRow: {flexDirection: 'row', justifyContent: 'space-between'},
  who: {flexDirection: 'row', alignItems: 'center', gap: 12},
  whoIcon: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  question: {lineHeight: 38},
  box: {backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 16, gap: 10},
  warn: {borderColor: colors.red},
  cardPick: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 12},
  cardPickOn: {borderColor: colors.blue, borderWidth: 2},
  cardPickLeft: {flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1},
  cardSwatch: {width: 28, height: 18, borderRadius: 3},
  line: {flexDirection: 'row', gap: 10, alignItems: 'flex-start'},
  flex: {flex: 1},
  conditionGroup: {gap: 6},
  conditionOr: {marginVertical: 2},
  conditionJoin: {width: 34},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  footer: {paddingHorizontal: 20, paddingBottom: 8, gap: 4},
});
