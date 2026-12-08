import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Linking, Pressable, StyleSheet, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {WebView, type WebViewMessageEvent} from 'react-native-webview';
import type {ShouldStartLoadRequest, WebViewErrorEvent, WebViewHttpErrorEvent} from 'react-native-webview/lib/WebViewTypes';
import {useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useTranslation} from 'react-i18next';
import {answerFlowDeps, identityDeps} from '../app/deps';
import {identityGate, identityStatus, prefillFor} from '../domain/identityStatement';
import {AppError, toAppError} from '../errors';
import {navigationDecision, parsePageMessage, type NavigationDecision} from '../services/identityPage';
import {createIdentitySession, identityCompletion, type IdentitySession} from '../services/identityVerification';
import {session, useSession} from '../state/session';
import type {RootStackParamList} from '../navigation/types';
import {Icon, PrimaryButton, Txt} from '../ui/components';
import {dateTimeDots} from '../ui/describe';
import {colors} from '../ui/theme';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type Phase =
  | {kind: 'starting'}
  | {kind: 'page'; session: IdentitySession}
  | {kind: 'checking'; session: IdentitySession}
  | {kind: 'done'; expiresAtMs: number};

const log = (message: string) => console.log(message);

/** The scheme of a link, for a log line or an error detail: a bank app link can carry a one-time token. */
function schemeOf(url: string): string {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url);
  return m === null ? 'none' : m[1].toLowerCase();
}

async function openOutside(decision: Extract<NavigationDecision, {kind: 'external'}>): Promise<void> {
  try {
    await Linking.openURL(decision.url);
    return;
  } catch (err) {
    if (decision.storePackage === null) throw err;
  }
  // Android: the app the page asked for is not installed; its store page instead.
  await Linking.openURL(`market://details?id=${decision.storePackage}`);
}

/**
 * Phone identity verification: the KProof server's page in a WebView, then the
 * signed statement is read, checked and stored (services/identityVerification.ts).
 * Opened from Settings, or by approving a request without a valid
 * verification; then it goes on to proving afterwards.
 */
export function IdentityVerificationScreen() {
  const {t} = useTranslation();
  const nav = useNavigation<Nav>();
  const {params} = useRoute<RouteProp<RootStackParamList, 'IdentityVerification'>>();
  const vault = useSession((s) => s.vault);
  const [phase, setPhase] = useState<Phase>({kind: 'starting'});
  const complete = useRef<(() => Promise<unknown>) | null>(null);
  const started = useRef(false);
  const finished = useRef(false);
  // What the person had when the screen opened, for the line at the top.
  const [entryStatus] = useState(() => identityStatus(vault?.identity, Date.now(), answerFlowDeps.identityOrigin).kind);

  const leave = () => {
    finished.current = true;
    if (nav.canGoBack()) nav.goBack();
  };

  const fail = (err: unknown, fallback: 'E7001' | 'E7002' | 'E7004') => {
    if (finished.current) return;
    const e = toAppError(err, fallback);
    session.showError(e.code, e.detail);
    leave();
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const deps = identityDeps();
    const prefill = prefillFor(session.get().vault?.cards ?? []);
    createIdentitySession(deps, prefill).then(
      (s) => {
        complete.current = identityCompletion(deps, s, prefill);
        setPhase({kind: 'page', session: s});
      },
      (err) => fail(err, 'E7001'),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** After a verification opened by approving a request: on to proving, if it is this card's holder. */
  const continueToProof = async (proveWith: NonNullable<RootStackParamList['IdentityVerification']>) => {
    const current = await session.whenUnlocked();
    const card = current.cards.find((c) => c.type === proveWith.proveWith);
    const request = session.get().pendingRequest;
    if (card === undefined || request === null || request.requestId !== proveWith.requestId) {
      // The card was removed or the request replaced meanwhile; the request screen shows what is there now.
      leave();
      return;
    }
    const gate = identityGate(current.identity, card.fields, Date.now(), answerFlowDeps.identityOrigin);
    if (gate.kind !== 'ok') {
      session.showError(gate.kind === 'mismatch' ? 'E7005' : 'E7006', `after verification: ${gate.kind}`);
      leave();
      return;
    }
    finished.current = true;
    session.startProving(request.requestId);
    nav.replace('Proving', {card: proveWith.proveWith});
  };

  const onDone = (s: IdentitySession) => {
    if (complete.current === null) return;
    setPhase({kind: 'checking', session: s});
    complete.current().then(
      async () => {
        if (finished.current) return;
        if (params !== undefined) {
          await continueToProof(params);
          return;
        }
        const status = identityStatus(session.get().vault?.identity, Date.now(), answerFlowDeps.identityOrigin);
        if (status.kind !== 'valid') {
          fail(new Error(`stored verification reads as ${status.kind}`), 'E7002');
          return;
        }
        setPhase({kind: 'done', expiresAtMs: status.expiresAtMs});
      },
      (err) => fail(err, 'E7002'),
    );
  };

  const onMessage = (event: WebViewMessageEvent) => {
    if (phase.kind !== 'page') return;
    const message = parsePageMessage(event.nativeEvent.data);
    switch (message.kind) {
      case 'done':
        onDone(phase.session);
        return;
      case 'closed':
        leave();
        return;
      case 'error':
        // The page's code decides which error the person reads (services/identityPage.ts).
        fail(new AppError(message.code, `the page reported ${message.pageCode}`), 'E7004');
        return;
      case 'other':
        return;
    }
  };

  const onShouldStartLoad = (req: ShouldStartLoadRequest): boolean => {
    const decision = navigationDecision(req.url);
    switch (decision.kind) {
      case 'load':
        return true;
      case 'ignore':
        log(`[identity] navigation not followed (${schemeOf(req.url)}: ${decision.reason})`);
        return false;
      case 'external':
        log(`[identity] opening an app link (${schemeOf(decision.url)})`);
        openOutside(decision).catch(() => session.showError('E7007', `no app opened the ${schemeOf(decision.url)} link`));
        return false;
    }
  };

  const onPageError = (event: WebViewErrorEvent) => {
    fail(new Error(`the page did not load (${event.nativeEvent.code})`), 'E7004');
  };

  const onHttpError = (event: WebViewHttpErrorEvent) => {
    // Only the page itself; a sub-resource answering an error is the page's business.
    if (phase.kind === 'page' && event.nativeEvent.url === phase.session.pageUrl) {
      fail(new Error(`the page answered HTTP ${event.nativeEvent.statusCode}`), 'E7004');
    }
  };

  const showsPage = phase.kind === 'page' || phase.kind === 'checking';
  // Opened by approving a request: why the person is here. A valid verification never opens it from there.
  const leadKey = {none: 'identity.neededNone', expired: 'identity.neededExpired', valid: null} as const;
  const lead = params === undefined || leadKey[entryStatus] === null ? null : t(leadKey[entryStatus]!);

  return (
    <SafeAreaView style={styles.root} testID="identity-screen">
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('identity.back')} style={styles.back} onPress={leave} testID="identity-close">
          <Icon name="back" />
        </Pressable>
        <Txt weight="bold" size={17}>
          {t('identity.title')}
        </Txt>
      </View>
      {lead !== null && phase.kind !== 'done' ? (
        <Txt size={14} color={colors.muted} style={styles.lead}>
          {lead}
        </Txt>
      ) : null}

      {showsPage ? (
        <WebView
          source={{uri: phase.session.pageUrl}}
          style={styles.web}
          // Every navigation goes through onShouldStartLoad; the library's own
          // list would otherwise hand non-web links to the OS without asking.
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={onShouldStartLoad}
          onMessage={onMessage}
          onError={onPageError}
          onHttpError={onHttpError}
          javaScriptEnabled
          domStorageEnabled
          setSupportMultipleWindows={false}
          cacheEnabled={false}
          testID="identity-webview"
        />
      ) : null}

      {phase.kind === 'starting' || phase.kind === 'checking' ? (
        <View style={styles.overlay}>
          <ActivityIndicator color={colors.blue} />
          <Txt size={15} color={colors.muted}>
            {phase.kind === 'starting' ? t('identity.starting') : t('identity.checking')}
          </Txt>
        </View>
      ) : null}

      {phase.kind === 'done' ? (
        <View style={styles.done}>
          <Icon name="checkCircle" size={48} color={colors.blue} />
          <Txt weight="bold" size={22}>
            {t('identity.doneTitle')}
          </Txt>
          <Txt size={15} color={colors.muted}>
            {t('identity.doneBody', {date: dateTimeDots(phase.expiresAtMs)})}
          </Txt>
          <PrimaryButton label={t('identity.doneButton')} onPress={leave} testID="identity-done" />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.paper},
  header: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8},
  back: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  lead: {paddingHorizontal: 20, paddingBottom: 8},
  web: {flex: 1, backgroundColor: colors.paper},
  overlay: {
    ...StyleSheet.absoluteFillObject,
    top: 60,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    backgroundColor: colors.paper,
  },
  done: {flex: 1, padding: 24, gap: 12, justifyContent: 'center'},
});
