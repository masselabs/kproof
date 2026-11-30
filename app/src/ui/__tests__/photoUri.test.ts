import {photoUri} from '../photo';

// The shape a real import delivered (2026-11-27, driver licence and resident
// card): the image bytes as a hex string, here a JPEG and a PNG header.
const JPEG_HEX = 'ffd8ffe000104a46494600010100';
const PNG_HEX = '89504e470d0a1a0a0000000d49484452';

describe('the ID photo on the card', () => {
  it('a JPEG sent as hex becomes a JPEG data URI of the same bytes', () => {
    const uri = photoUri(JPEG_HEX);
    expect(uri).toBe(`data:image/jpeg;base64,${Buffer.from(JPEG_HEX, 'hex').toString('base64')}`);
  });
  it('a PNG sent as hex becomes a PNG data URI, and upper-case hex is the same picture', () => {
    const expected = `data:image/png;base64,${Buffer.from(PNG_HEX, 'hex').toString('base64')}`;
    expect(photoUri(PNG_HEX)).toBe(expected);
    expect(photoUri(PNG_HEX.toUpperCase())).toBe(expected);
  });
  it('every length of hex encodes to the same base64 Node does (padding)', () => {
    for (const extra of ['', 'aa', 'aabb', 'aabbcc']) {
      const hex = JPEG_HEX + extra;
      expect(photoUri(hex)).toBe(`data:image/jpeg;base64,${Buffer.from(hex, 'hex').toString('base64')}`);
    }
  });
  it('a JPEG or PNG already in base64 is passed through', () => {
    const jpeg = Buffer.from(JPEG_HEX, 'hex').toString('base64');
    const png = Buffer.from(PNG_HEX, 'hex').toString('base64');
    expect(photoUri(jpeg)).toBe(`data:image/jpeg;base64,${jpeg}`);
    expect(photoUri(png)).toBe(`data:image/png;base64,${png}`);
  });
  it('surrounding whitespace is not part of the image', () => {
    expect(photoUri(`  ${JPEG_HEX}\n`)).toBe(photoUri(JPEG_HEX));
  });
  it('no photo, an empty one, odd-length hex, or a format a phone may not decode keeps the placeholder', () => {
    const gifHex = '474946383961';
    const jp2Hex = '0000000c6a5020200d0a870a';
    for (const v of [undefined, '', '   ', JPEG_HEX.slice(0, -1), gifHex, jp2Hex, 'R0lGODlh', 'PHN2Zz4=', 'not base64 at all', '<script>']) {
      expect(photoUri(v)).toBeNull();
    }
  });
});
