import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, StyleSheet, View} from 'react-native';
import {useTranslation} from 'react-i18next';
import {useSession} from '../state/session';
import {colors} from './theme';
import {Icon, Txt} from './components';

/** The check stays on screen at least this long, so it reads as a step and not a flicker. */
export const MIN_CHECKING_MS = 3500;
/** How long "valid" stays before the overlay goes: long enough to read two lines (checking + valid is about five and a half seconds). */
export const VALID_MS = 2000;

type Phase = 'hidden' | 'checking' | 'valid';

/**
 * The cards' status check (app/statusCheck.ts), shown in the middle of the
 * screen over whatever is open: a spinner with what is being checked, then
 * "valid" for a moment. A check that fails or finds a revoked ID closes it at
 * once: the home card says the check is needed, or the error sheet explains
 * the revoked ID, and two sheets are never stacked.
 */
export function StatusCheckOverlay() {
  const {t} = useTranslation();
  // An import's check is quiet, and the overlay steps aside for the error sheet.
  const checking = useSession((s) => s.statusCheck.checking && s.statusCheck.quiet !== true);
  const errorShown = useSession((s) => s.error !== null);
  const result = useSession((s) => s.statusCheck.result);
  const [phase, setPhase] = useState<Phase>('hidden');
  const startedAt = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  useEffect(() => {
    const later = (ms: number, fn: () => void) => void timers.current.push(setTimeout(fn, ms));
    if (checking) {
      timers.current.forEach(clearTimeout);
      timers.current = [];
      if (phase === 'hidden') startedAt.current = Date.now();
      setPhase('checking');
      return;
    }
    if (phase !== 'checking') return;
    if (result !== 'valid') {
      setPhase('hidden');
      return;
    }
    const wait = Math.max(0, MIN_CHECKING_MS - (Date.now() - startedAt.current));
    later(wait, () => {
      setPhase('valid');
      later(VALID_MS, () => setPhase('hidden'));
    });
    // phase is read, not followed: a phase change must not restart the timers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checking, result]);

  if (phase === 'hidden' || errorShown) return null;
  const valid = phase === 'valid';
  // A plain layer, not a Modal: on iOS a second native modal presented while
  // this one was up (the error sheet) never appeared and left the screen
  // unresponsive (2026-12-10). The error sheet, a Modal, always sits above it.
  return (
    <View style={styles.layer} pointerEvents="auto">
      <View style={styles.scrim}>
        <View style={styles.box} testID={valid ? 'status-overlay-valid' : 'status-overlay-checking'} accessibilityLiveRegion="polite">
          <View style={[styles.mark, valid && styles.markValid]}>
            {valid ? <Icon name="check" size={34} color={colors.white} /> : <ActivityIndicator size="large" color={colors.blue} />}
          </View>
          <Txt weight="bold" size={20} style={styles.center}>
            {t(valid ? 'statusOverlay.validTitle' : 'statusOverlay.checkingTitle')}
          </Txt>
          <Txt size={15} color={colors.muted} style={[styles.center, styles.body]}>
            {t(valid ? 'statusOverlay.validBody' : 'statusOverlay.checkingBody')}
          </Txt>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {...StyleSheet.absoluteFillObject, zIndex: 1000, elevation: 1000},
  scrim: {flex: 1, backgroundColor: colors.scrimStrong, alignItems: 'center', justifyContent: 'center', padding: 32},
  box: {
    backgroundColor: colors.card,
    borderRadius: 24,
    paddingTop: 32,
    paddingBottom: 28,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 10,
    width: '100%',
    maxWidth: 320,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 24,
    shadowOffset: {width: 0, height: 12},
    elevation: 12,
  },
  mark: {width: 76, height: 76, borderRadius: 38, backgroundColor: colors.blueTint, alignItems: 'center', justifyContent: 'center', marginBottom: 8},
  markValid: {backgroundColor: colors.blue},
  center: {textAlign: 'center'},
  body: {lineHeight: 22},
});
