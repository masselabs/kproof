/**
 * React Native's own SafeAreaView pads only on iOS. With edge-to-edge on
 * Android (android/gradle.properties `edgeToEdgeEnabled=true`, and forced by
 * Android 16 for targetSdk 36), a screen wrapped in it draws under the status
 * bar. Every screen takes SafeAreaView from react-native-safe-area-context.
 */
import * as fs from 'fs';
import * as path from 'path';
import {sheetBottomPadding} from '../ui/sheetPadding';

const ROOT = path.resolve(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sourceFiles(full);
    }
    return /\.(tsx?|jsx?)$/.test(entry.name) ? [full] : [];
  });
}

const CORE_SAFE_AREA = /import\s*\{[^}]*\bSafeAreaView\b[^}]*\}\s*from\s*['"]react-native['"]/;

describe('safe area on Android', () => {
  const files = [...sourceFiles(path.join(ROOT, 'src')), path.join(ROOT, 'App.tsx')];

  it('scans the app source', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it("no file imports React Native's iOS-only SafeAreaView", () => {
    const offenders = files
      .filter(file => CORE_SAFE_AREA.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  // A bottom sheet reaches the bottom of the window; edge-to-edge puts the
  // Android navigation bar over it. Every file that draws a Modal sheet takes
  // its bottom padding from useSheetBottomPadding (measured 2026-12-08: the
  // error sheet's button sat half under the bar with a fixed padding of 40).
  // A dialog centred in the window never reaches the bar, so it is not a sheet.
  const CENTRED_DIALOGS = [path.join('ui', 'StatusCheckOverlay.tsx')];

  it('every screen that draws a Modal pads it clear of the navigation bar', () => {
    const missing = files
      .filter(file => !file.endsWith(path.join('ui', 'components.tsx')))
      .filter(file => !CENTRED_DIALOGS.some(d => file.endsWith(d)))
      .filter(file => {
        const text = fs.readFileSync(file, 'utf8');
        return /<Modal\b/.test(text) && !/useSheetBottomPadding\(\)/.test(text);
      })
      .map(file => path.relative(ROOT, file));
    expect(missing).toEqual([]);
  });

  it('a centred dialog is really centred: its scrim centres it vertically', () => {
    for (const d of CENTRED_DIALOGS) {
      const text = fs.readFileSync(path.join(ROOT, 'src', d), 'utf8');
      expect(/scrim: \{[^}]*justifyContent: 'center'/.test(text)).toBe(true);
    }
  });

  it('the sheet padding is at least 40 and always 16 clear of the bar', () => {
    expect(sheetBottomPadding(0)).toBe(40);
    expect(sheetBottomPadding(24)).toBe(40);
    expect(sheetBottomPadding(25)).toBe(41);
    expect(sheetBottomPadding(34)).toBe(50); // iOS home indicator
    expect(sheetBottomPadding(48)).toBe(64); // Android 3-button bar, Galaxy A23
  });

  it('the pattern catches the import shape it guards against', () => {
    expect(CORE_SAFE_AREA.test("import {Text, SafeAreaView, View} from 'react-native';")).toBe(true);
    expect(CORE_SAFE_AREA.test("import {\n  View,\n  SafeAreaView,\n} from 'react-native';")).toBe(true);
    expect(CORE_SAFE_AREA.test("import {SafeAreaView} from 'react-native-safe-area-context';")).toBe(false);
  });
});
