/**
 * One end of a birth-date range: a field showing the date (or "no limit"),
 * the platform's own date picker to change it, and a clear button for an open
 * end. Android opens its date dialog; iOS shows the spinner in a sheet with
 * cancel and done, so turning the wheels does not change the range until done.
 */
import React, {useState} from 'react';
import {Modal, Platform, Pressable, StyleSheet, View} from 'react-native';
import DateTimePicker, {DateTimePickerAndroid, type DateTimePickerEvent} from '@react-native-community/datetimepicker';
import {useTranslation} from 'react-i18next';
import {Icon, Txt, useSheetBottomPadding} from './components';
import {colors} from './theme';

/** "YYYYMMDD" as a local date at midnight. */
export function ymdToDate(ymd: string): Date {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(ymd);
  if (!m) throw new Error(`'${ymd}' is not YYYYMMDD`);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** A local date as "YYYYMMDD". */
export function dateToYmd(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
}

const dots = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;

export function DateField(props: {
  label: string;
  value: string | undefined;
  onChange: (ymd: string | undefined) => void;
  /** The first and last days the picker offers. */
  minimum: Date;
  maximum: Date;
  /** Where the picker starts when the field is empty. */
  start: Date;
  testID: string;
}) {
  const {t, i18n} = useTranslation();
  const [draft, setDraft] = useState<Date | null>(null);
  const bottom = useSheetBottomPadding();
  const initial = props.value === undefined ? props.start : ymdToDate(props.value);

  const open = () => {
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: initial,
        mode: 'date',
        minimumDate: props.minimum,
        maximumDate: props.maximum,
        onChange: (event: DateTimePickerEvent, date?: Date) => {
          if (event.type === 'set' && date !== undefined) props.onChange(dateToYmd(date));
        },
      });
      return;
    }
    setDraft(initial);
  };

  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.label} ${props.value === undefined ? t('proofs.noLimit') : dots(props.value)}`}
        onPress={open}
        testID={props.testID}
        style={({pressed}) => [styles.field, pressed && styles.pressed]}>
        <Txt size={12} color={colors.muted}>
          {props.label}
        </Txt>
        <Txt weight="semibold" size={15} color={props.value === undefined ? colors.faint : colors.ink}>
          {props.value === undefined ? t('proofs.noLimit') : dots(props.value)}
        </Txt>
      </Pressable>
      {props.value === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('proofs.clearDate', {label: props.label})}
          onPress={() => props.onChange(undefined)}
          hitSlop={8}
          testID={`${props.testID}-clear`}
          style={styles.clear}>
          <Icon name="close" size={14} color={colors.muted} />
        </Pressable>
      )}
      {Platform.OS === 'android' ? null : (
        <Modal visible={draft !== null} transparent animationType="slide" onRequestClose={() => setDraft(null)}>
          <Pressable style={styles.scrim} onPress={() => setDraft(null)} testID={`${props.testID}-scrim`} />
          <View style={[styles.sheet, {paddingBottom: bottom}]}>
            <View style={styles.sheetHead}>
              <Pressable accessibilityRole="button" onPress={() => setDraft(null)} hitSlop={8} testID={`${props.testID}-cancel`}>
                <Txt size={16} color={colors.muted}>
                  {t('proofs.cancel')}
                </Txt>
              </Pressable>
              <Txt weight="semibold" size={16}>
                {props.label}
              </Txt>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  if (draft !== null) props.onChange(dateToYmd(draft));
                  setDraft(null);
                }}
                hitSlop={8}
                testID={`${props.testID}-done`}>
                <Txt weight="bold" size={16} color={colors.blue}>
                  {t('proofs.done')}
                </Txt>
              </Pressable>
            </View>
            {draft === null ? null : (
              <DateTimePicker
                value={draft}
                mode="date"
                display="spinner"
                locale={i18n.language === 'ko' ? 'ko-KR' : 'en-US'}
                minimumDate={props.minimum}
                maximumDate={props.maximum}
                themeVariant="light"
                onChange={(_event: DateTimePickerEvent, date?: Date) => {
                  if (date !== undefined) setDraft(date);
                }}
                testID={`${props.testID}-picker`}
              />
            )}
          </View>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {flex: 1, flexDirection: 'row', alignItems: 'center'},
  field: {flex: 1, gap: 2, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  pressed: {opacity: 0.75},
  clear: {position: 'absolute', right: 8, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.paper},
  scrim: {flex: 1, backgroundColor: colors.scrim},
  sheet: {backgroundColor: colors.white, borderTopLeftRadius: 16, borderTopRightRadius: 16},
  sheetHead: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
});
