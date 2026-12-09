/**
 * The age question's condition blocks, drawn from the SDK's form
 * (sdk/src/conditionForm.ts): every rule and every word is the SDK's, this
 * file only draws it and turns taps into the SDK's operations. One block is
 * active (blue border, "편집 중"): the preset buttons fill it and nothing
 * else; tap another block to edit it. A row that cannot be asked for is red
 * with its reason on the row, and × removes it in one tap.
 */
import React from 'react';
import {Pressable, StyleSheet, TextInput, View} from 'react-native';
import {
  FIRST_BIRTH_DAY,
  FormError,
  MAX_CONDITIONS,
  WHAT,
  WHATS,
  activate,
  addBlock,
  addRow,
  clearAll,
  formText,
  newRow,
  removeBlock,
  removeRow,
  rowCount,
  rowProblem,
  rowProblemText,
  setRow,
  type ConditionForm,
  type FormLanguage,
  type Row,
  type What,
} from '@kproof/sdk';
import {DateField, ymdToDate} from './DateField';
import {Icon, Txt} from './components';
import {colors} from './theme';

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

function LinkButton(props: {label: string; onPress: () => void; disabled?: boolean; testID: string; tone?: 'blue' | 'red'; dashed?: boolean}) {
  const color = props.tone === 'red' ? colors.red : colors.blue;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{disabled: props.disabled === true}}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      testID={props.testID}
      style={[styles.link, props.dashed && styles.dashed, props.disabled && styles.off]}>
      <Txt weight="semibold" size={13} color={color}>
        {props.label}
      </Txt>
    </Pressable>
  );
}

export function ConditionEditor(props: {form: ConditionForm; lang: FormLanguage; onChange: (form: ConditionForm) => void; onRefused: (message: string) => void}) {
  const {form, lang} = props;
  const T = formText(lang);
  const full = rowCount(form) >= MAX_CONDITIONS;
  const today = new Date();
  const firstDay = ymdToDate(FIRST_BIRTH_DAY);

  /** An operation the 16-condition cap may refuse: the reason is shown, the form stays. */
  const run = (op: () => ConditionForm) => {
    try {
      props.onChange(op());
    } catch (err) {
      if (!(err instanceof FormError)) throw err;
      props.onRefused(T.formProblem.tooMany(MAX_CONDITIONS));
    }
  };
  const put = (bi: number, ri: number, row: Row) => run(() => setRow(form, bi, ri, row));

  const rowView = (row: Row, bi: number, ri: number) => {
    const id = `cond-${bi}-${ri}`;
    const spec = WHAT[row.what];
    const problem = rowProblem(row);
    return (
      <View style={[styles.row, problem !== null && styles.rowBad]} testID={id}>
        <View style={styles.rowHead}>
          <View style={styles.chips}>
            {WHATS.map((w: What) => (
              <Chip key={w} label={T.what[w]} on={row.what === w} onPress={() => put(bi, ri, newRow(w))} testID={`${id}-what-${w}`} />
            ))}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={T.ui.removeRow}
            onPress={() => run(() => removeRow(form, bi, ri))}
            hitSlop={8}
            testID={`${id}-remove`}
            style={[styles.remove, problem !== null && styles.removeBad]}>
            <Icon name="close" size={14} color={problem !== null ? colors.red : colors.muted} />
          </Pressable>
        </View>
        {row.what === 'yearLast' ? (
          <View style={styles.chips}>
            <Chip label={T.ui.pickDigits} on={row.mode === 'set'} onPress={() => put(bi, ri, {...row, mode: 'set'})} testID={`${id}-mode-set`} />
            <Chip label={T.ui.range} on={row.mode === 'range'} onPress={() => put(bi, ri, {...row, mode: 'range'})} testID={`${id}-mode-range`} />
          </View>
        ) : null}
        {row.mode === 'set' ? (
          <View style={styles.chips} accessibilityLabel={T.ui.allowed}>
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
              label={T.ui.from}
              value={row.from === '' ? undefined : row.from}
              onChange={(ymd) => put(bi, ri, {...row, from: ymd ?? ''})}
              minimum={firstDay}
              maximum={today}
              start={row.to === '' ? new Date(today.getFullYear() - 30, 0, 1) : ymdToDate(row.to)}
              testID={`${id}-from`}
            />
            <Txt size={15} color={colors.muted}>
              ~
            </Txt>
            <DateField
              label={T.ui.to}
              value={row.to === '' ? undefined : row.to}
              onChange={(ymd) => put(bi, ri, {...row, to: ymd ?? ''})}
              minimum={firstDay}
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
                    {end === 'from' ? T.ui.from : T.ui.to}
                  </Txt>
                  <TextInput
                    value={row[end]}
                    onChangeText={(v) => put(bi, ri, {...row, [end]: v.replace(/[^0-9]/g, '').slice(0, spec.width)})}
                    onFocus={() => {
                      if (form.active !== bi) props.onChange(activate(form, bi));
                    }}
                    keyboardType="number-pad"
                    maxLength={spec.width}
                    placeholder={spec[end]}
                    placeholderTextColor={colors.faint}
                    accessibilityLabel={`${T.what[row.what]} ${end === 'from' ? T.ui.from : T.ui.to}`}
                    style={[styles.input, problem !== null && styles.inputBad]}
                    testID={`${id}-${end}`}
                  />
                </View>
              </React.Fragment>
            ))}
          </View>
        )}
        {problem === null ? null : (
          <Txt size={12} weight="semibold" color={colors.red} testID={`${id}-why`}>
            {rowProblemText(row, problem, lang)}
          </Txt>
        )}
      </View>
    );
  };

  return (
    <View style={styles.wrap} testID="cond-editor">
      {form.blocks.map((block, bi) => {
        const active = form.active === bi;
        return (
          <React.Fragment key={bi}>
            {bi > 0 ? (
              <Txt weight="bold" size={13} color={colors.blue} style={styles.or} testID="cond-or">
                {T.ui.or}
              </Txt>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{selected: active}}
              onPress={() => {
                if (!active) props.onChange(activate(form, bi));
              }}
              testID={`cond-block-${bi}`}
              style={[styles.block, active && styles.blockActive]}>
              <View style={styles.blockHead}>
                <Txt weight="bold" size={13}>
                  {T.ui.block(bi + 1)}
                </Txt>
                <Txt size={12} weight={active ? 'bold' : 'regular'} color={active ? colors.blue : colors.muted} style={styles.flex}>
                  {active ? T.ui.editing : T.ui.tapToEdit}
                </Txt>
                <LinkButton label={T.ui.removeBlock} tone="red" onPress={() => run(() => removeBlock(form, bi))} testID={`cond-remove-block-${bi}`} />
              </View>
              {block.rows.length === 0 ? (
                <Txt size={13} color={colors.muted} testID={`cond-empty-${bi}`}>
                  {T.ui.emptyBlock}
                </Txt>
              ) : null}
              {block.rows.map((row, ri) => (
                <React.Fragment key={ri}>
                  {ri > 0 ? (
                    <Txt size={12} color={colors.muted} style={styles.and}>
                      {T.ui.and}
                    </Txt>
                  ) : null}
                  {rowView(row, bi, ri)}
                </React.Fragment>
              ))}
              <LinkButton label={T.ui.addAnd} dashed disabled={full} onPress={() => run(() => addRow(form, bi))} testID={`cond-add-and-${bi}`} />
            </Pressable>
          </React.Fragment>
        );
      })}
      <View style={styles.footer}>
        <LinkButton label={T.ui.addOr} dashed disabled={full} onPress={() => run(() => addBlock(form))} testID="cond-add-or" />
        <LinkButton label={T.ui.clearAll} tone="red" onPress={() => props.onChange(clearAll(form))} testID="cond-clear" />
      </View>
      {full ? (
        <Txt size={12} color={colors.muted} testID="cond-full">
          {T.formProblem.tooMany(MAX_CONDITIONS)}
        </Txt>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {gap: 8},
  block: {gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper},
  blockActive: {borderWidth: 2, borderColor: colors.blue, backgroundColor: colors.blueTint},
  blockHead: {flexDirection: 'row', alignItems: 'center', gap: 8},
  flex: {flex: 1},
  row: {gap: 8, padding: 10, borderRadius: 10, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line},
  rowBad: {borderColor: colors.red, backgroundColor: colors.redTint},
  rowHead: {flexDirection: 'row', alignItems: 'flex-start', gap: 8},
  chips: {flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  chip: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  chipOn: {backgroundColor: colors.blue, borderColor: colors.blue},
  remove: {width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.paper},
  removeBad: {backgroundColor: colors.white, borderWidth: 1, borderColor: colors.red},
  range: {flexDirection: 'row', alignItems: 'center', gap: 8},
  end: {flex: 1, gap: 2},
  input: {borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: colors.ink, backgroundColor: colors.white},
  inputBad: {borderColor: colors.red},
  and: {alignSelf: 'center'},
  or: {alignSelf: 'center', marginVertical: 2},
  footer: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8},
  link: {paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
  dashed: {borderStyle: 'dashed', borderColor: colors.blue},
  off: {opacity: 0.4},
});
