/**
 * The bottom padding of a bottom sheet. The app draws edge-to-edge, so a sheet
 * that reaches the bottom of the window sits behind the Android navigation bar
 * (and the iOS home indicator); a fixed padding left the sheet's last button
 * half under the bar (Galaxy A23, 2026-12-08). At least 40, and always clear of
 * the bar by 16.
 */
export function sheetBottomPadding(bottomInset: number): number {
  return Math.max(40, bottomInset + 16);
}
