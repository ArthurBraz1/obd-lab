// The coach engine must reproduce the original OBD Coach app row for row when replaying the owner's logs.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { createCoach } from '../src/core/coach.js';
import { parseLog, replaySteps } from '../src/core/replay.js';

const DIR = new URL('./private/', import.meta.url).pathname;
const has = fs.existsSync(DIR + 'oldcoach_expected.json');
(has ? describe : describe.skip)('coach parity with the old OBD Coach', () => {
  const exp = has ? JSON.parse(fs.readFileSync(DIR + 'oldcoach_expected.json', 'utf8')) : {};
  const prof = has ? JSON.parse(fs.readFileSync(DIR + 'coach_profile.json', 'utf8')) : {};
  for (const [log, e] of Object.entries(exp)) {
    it(log, () => {
      const coach = createCoach({ profile: prof, simulatedMotion: true, robustGrade: false, fastPrompt: false });
      const L = parseLog(fs.readFileSync(DIR + log, 'utf8'));
      for (const _ of replaySteps(coach, L)) { /* run to the end */ }
      const T = coach.TRIP;
      expect(T.prompts).toEqual(e.prompts);
      expect(T.followed).toEqual(e.followed);
      expect(T.km).toBeCloseTo(e.km, 9);
      expect(T.L).toBeCloseTo(e.L, 9);
      expect(coach.csvOf(T)).toBe(e.csv);
    });
  }
});
