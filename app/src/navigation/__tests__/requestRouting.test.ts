import {requestTakesOver} from '../requestRouting';

describe('which screens a waiting request takes over', () => {
  it.each(['Tabs', 'SettingsLanguage', 'Demo', undefined])('takes over %s', (route) => {
    expect(requestTakesOver(route)).toBe(true);
  });

  it.each(['Request', 'Proving', 'Done', 'Scan', 'IdentityVerification'])('leaves %s alone', (route) => {
    expect(requestTakesOver(route)).toBe(false);
  });

  it('leaves the import alone, so "add another ID" from a request stays on the import', () => {
    expect(requestTakesOver('AddId')).toBe(false);
  });

  it('an unknown route name is taken over, not mistaken for one of the held screens', () => {
    expect(requestTakesOver('addid')).toBe(true);
    expect(requestTakesOver('')).toBe(true);
  });
});
