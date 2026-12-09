import React from 'react';
import {Modal, Pressable, StyleSheet, View} from 'react-native';
import {useTranslation} from 'react-i18next';
import {session, useSession} from '../state/session';
import {colors} from './theme';
import {Icon, PrimaryButton, Txt, useSheetBottomPadding} from './components';

/**
 * "The service has your answer; go back yourself." Shown only when the app
 * could not switch back by itself (iOS with no scheme to open). Not the
 * ErrorModal: nothing failed here.
 */
export function ReturnNotice() {
  const {t} = useTranslation();
  const kind = useSession((s) => s.returnNotice);
  const paddingBottom = useSheetBottomPadding();
  if (kind === null) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={session.clearReturnNotice}>
      <Pressable style={styles.scrim} onPress={session.clearReturnNotice}>
        <Pressable style={[styles.sheet, {paddingBottom}]} onPress={() => undefined} testID="return-notice">
          <View style={styles.badge}>
            <Icon name="check" size={28} color={colors.white} />
          </View>
          <Txt weight="bold" size={20}>
            {t(`returnNotice.${kind}.title`)}
          </Txt>
          <Txt size={15} color={colors.muted}>
            {t(`returnNotice.${kind}.body`)}
          </Txt>
          <Txt size={13} color={colors.muted} testID="return-notice-hint">
            {t('returnNotice.hint')}
          </Txt>
          <View style={styles.gap} />
          <PrimaryButton testID="return-notice-close" label={t('returnNotice.close')} onPress={session.clearReturnNotice} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: {flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end'},
  sheet: {backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24, paddingBottom: 40, gap: 8},
  badge: {width: 48, height: 48, borderRadius: 24, backgroundColor: colors.blue, alignItems: 'center', justifyContent: 'center', marginBottom: 4},
  gap: {height: 8},
});
