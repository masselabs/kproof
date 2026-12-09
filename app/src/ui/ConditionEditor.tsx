/**
 * The age question's condition blocks, as on the demo page: each row says
 * what to compare (생년월일 전체 / 출생 연도 / 월 / 일 / 월·일 / 연도 끝자리), then
 * a range (from–to; empty is an open end) or, for the year's last digit, the
 * digits allowed. Rows in a block are joined by "그리고"; blocks by "또는". A
 * whole-date row uses the platform date picker (DateField).
 */
import React from 'react';
import {Pressable, StyleSheet, TextInput, View} from 'react-native';
import {useTranslation} from 'react-i18next';
import {MAX_CONDITIONS} from '@kproof/sdk';
import {WHAT, WHATS, newRow, rowCount, type Blocks, type Row, type What} from '../domain/conditionForm';
import {DateField, ymdToDate} from './DateField';
import {Icon, Txt} from './components';
import {colors} from './theme';

const FIRST_BIRTH_DAY = new Date(1900, 0, 1);

function Chip(props: {label: string; on: boolean; onPress: () => void; testID: string; role?: 'radio' | 'checkbox'}) {
  return (
    <Pressable
      accessibilityRole={props.role ?? 'radio'}
      accessibilityState={props.role === 'checkbox' ? {checked: props.on} : {selected: props.on}}
      onPress={props.onPress}
      hitSlop={{top: 4, bottom: 4}}
      testID={props.testID}
      style={[styles.chip, props.on && styles.chipOn]}>
      <Txt weight={props.on ? 'bold' : 'regular'} size={13} color={props.on ? colors.white : colors.ink}>
        {props.label}
      </Txt>
    </Pressable>
  );
}

function AddButton(props: {label: string; onPress: () => void; disabled: boolean; testID: string}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{disabled: props.disabled}}
      disabled={props.disabled}
      onPress={props.onPress}
      testID={props.testID}
      style={[styles.add, props.disabled && styles.off]}>
      <Txt weight="semibold" size={14} color={colors.blue}>
        {props.label}
      </Txt>
    </Pressable>
  );
}

export function ConditionEditor(props: {blocks: Blocks; onChange: (blocks: Blocks) => void}) {
  const {t} = useTranslation();
  const {blocks} = props;
  const full = rowCount(blocks) >= MAX_CONDITIONS;
  const today = new Date();

  const put = (bi: number, ri: number, row: Row) => props.onChange(blocks.map((rows, b) => (b === bi ? rows.map((r, i) => (i === ri ? row : r)) : rows)));
  const remove = (bi: number, ri: number) =>
    props.onChange(blocks.map((rows, b) => (b === bi ? rows.filter((_, i) => i !== ri) : rows)).filter((rows) => rows.length > 0));

  const rowView = (row: Row, bi: number, ri: number) => {
    const id = `cond-${bi}-${ri}`;
    const spec = WHAT[row.what];
    return (
      <View style={styles.row} testID={id}>
        <View style={styles.rowHead}>
          <View style={styles.chips}>
            {WHATS.map((w: What) => (
              <Chip key={w} label={t(`proofs.cond.what.${w}`)} on={row.what === w} onPress={() => put(bi, ri, newRow(w))} testID={`${id}-what-${w}`} />
            ))}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t('proofs.cond.remove')} onPress={() => remove(bi, ri)} hitSlop={8} testID={`${id}-remove`} style={styles.remove}>
            <Icon name="close" size={14} color={colors.muted} />
          </Pressable>
        </View>
        {row.what === 'yearLast' ? (
          <View style={styles.chips}>
            <Chip label={t('proofs.cond.pickDigits')} on={row.mode === 'set'} onPress={() => put(bi, ri, {...row, mode: 'set'})} testID={`${id}-mode-set`} />
            <Chip label={t('proofs.cond.range')} on={row.mode === 'range'} onPress={() => put(bi, ri, {...row, mode: 'range'})} testID={`${id}-mode-range`} />
          </View>
        ) : null}
        {row.mode === 'set' ? (
          <View style={styles.chips} accessibilityLabel={t('proofs.cond.allowed')}>
            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => {
              const on = row.allowed.includes(d);
              return (
                <Chip
                  key={d}
                  role="checkbox"
                  label={String(d)}
                  on={on}
                  onPress={() => put(bi, ri, {...row, allowed: on ? row.allowed.filter((x) => x !== d) : [...row.allowed, d]})}
                  testID={`${id}-digit-${d}`}
                />
              );
            })}
          </View>
        ) : row.what === 'date' ? (
          <View style={styles.range}>
            <DateField
              label={t('proofs.birthFrom')}
              value={row.from === '' ? undefined : row.from}
              onChange={(ymd) => put(bi, ri, {...row, from: ymd ?? ''})}
              minimum={FIRST_BIRTH_DAY}
              maximum={today}
              start={row.to === '' ? new Date(today.getFullYear() - 30, 0, 1) : ymdToDate(row.to)}
              testID={`${id}-from`}
            />
            <Txt size={15} color={colors.muted}>
              ~
            </Txt>
            <DateField
              label={t('proofs.birthTo')}
              value={row.to === '' ? undefined : row.to}
              onChange={(ymd) => put(bi, ri, {...row, to: ymd ?? ''})}
              minimum={FIRST_BIRTH_DAY}
              maximum={today}
              start={row.from === '' ? today : ymdToDate(row.from)}
              testID={`${id}-to`}
            />
          </View>
        ) : (
          <View style={styles.range}>
            {(['from', 'to'] as const).map((end) => (
              <React.Fragment key={end}>
                {end === 'to' ? (
                  <Txt size={15} color={colors.muted}>
                    ~
                  </Txt>
                ) : null}
                <View style={styles.end}>
                  <Txt size={12} color={colors.muted}>
                    {t(end === 'from' ? 'proofs.cond.from' : 'proofs.cond.to')}
                  </Txt>
                  <TextInput
                    value={row[end]}
                    onChangeText={(v) => put(bi, ri, {...row, [end]: v.replace(/[^0-9]/g, '').slice(0, spec.width)})}
                    keyboardType="number-pad"
                    maxLength={spec.width}
                    placeholder={spec[end]}
                    placeholderTextColor={colors.faint}
                    accessibilityLabel={`${t(`proofs.cond.what.${row.what}`)} ${t(end === 'from' ? 'proofs.cond.from' : 'proofs.cond.to')}`}
                    style={styles.input}
                    testID={`${id}-${end}`}
                  />
                </View>
              </React.Fragment>
            ))}
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.wrap} testID="cond-editor">
      {blocks.map((rows, bi) => (
        <React.Fragment key={bi}>
          {bi > 0 ? (
            <Txt weight="bold" size={13} color={colors.blue} style={styles.or} testID="cond-or">
              {t('proofs.cond.or')}
            </Txt>
          ) : null}
          <View style={styles.block}>
            {rows.map((row, ri) => (
              <React.Fragment key={ri}>
                {ri > 0 ? (
                  <Txt size={12} color={colors.muted} style={styles.and}>
                    {t('proofs.cond.and')}
                  </Txt>
                ) : null}
                {rowView(row, bi, ri)}
              </React.Fragment>
            ))}
            <AddButton
              label={t('proofs.cond.addAnd')}
              disabled={full}
              onPress={() => props.onChange(blocks.map((r, b) => (b === bi ? [...r, newRow()] : r)))}
              testID={`cond-add-and-${bi}`}
            />
          </View>
        </React.Fragment>
      ))}
      <AddButton
        label={t(blocks.length === 0 ? 'proofs.cond.addFirst' : 'proofs.cond.addOr')}
        disabled={full}
        onPress={() => props.onChange([...blocks, [newRow()]])}
        testID="cond-add-or"
      />
      {full ? (
        <Txt size={12} color={colors.muted} testID="cond-full">
          {t('proofs.cond.full', {max: MAX_CONDITIONS})}
        </Txt>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {gap: 8},
  block: {gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper},
  row: {gap: 8, padding: 10, borderRadius: 10, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line},
  rowHead: {flexDirection: 'row', alignItems: 'flex-start', gap: 8},
  chips: {flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  chip: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  chipOn: {backgroundColor: colors.blue, borderColor: colors.blue},
  remove: {width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.paper},
  range: {flexDirection: 'row', alignItems: 'center', gap: 8},
  end: {flex: 1, gap: 2},
  input: {borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: colors.ink, backgroundColor: colors.white},
  and: {alignSelf: 'center'},
  or: {alignSelf: 'center', marginVertical: 2},
  add: {alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  off: {opacity: 0.4},
});
