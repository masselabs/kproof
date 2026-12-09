import type { Depth } from '@kproof/sdk';

/** The depths as the demo page names them. */
export const DEPTH_LABELS: Record<Depth, string> = {
  sido: '시·도',
  sigungu: '시·군·구',
  eupmyeondong: '읍·면·동',
  complex: '아파트 단지',
  building: '아파트 동',
};
