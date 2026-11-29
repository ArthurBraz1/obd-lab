// Parity with the original OBD Lab on the owner's real logs. Fixtures live in tests/private/ (gitignored),
// so this suite is skipped in CI and on any machine without them.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import * as A from '../src/core/analysis.js';

const DIR = new URL('./private/', import.meta.url).pathname;
const has = fs.existsSync(DIR + 'oldlab_expected.json');
const d = has ? describe : describe.skip;

d('parity with the old OBD Lab', () => {
  const expected = has ? JSON.parse(fs.readFileSync(DIR + 'oldlab_expected.json', 'utf8')) : {};
  const vehicles = has ? JSON.parse(fs.readFileSync(DIR + 'vehicles.json', 'utf8')) : {};
  for (const [log, exp] of Object.entries(expected)) {
    it(log, () => {
      A.setGarage(JSON.parse(JSON.stringify(vehicles)));
      const P = A.parseText(fs.readFileSync(DIR + log, 'utf8'));
      const S = A.makeSession(log.replace(/\.csv$/, ''), P.format, P.sigs);
      A.setSessions([S]);
      const got = S.checks.map(c => ({ s: c.s, t: c.t, v: c.v }));
      expect(got).toEqual(exp.checks);
      const h = A.habits(S);
      expect(isFinite(h.score) ? String(Math.round(h.score)) : '—').toBe(exp.score);
    });
  }
});
