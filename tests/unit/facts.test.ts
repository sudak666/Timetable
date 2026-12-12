import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FACTS } from '../../src/data/facts';

const KT = 'android/feature/today/src/main/kotlin/com/gifwarno/rozklad/feature/today/Facts.kt';

describe('цікаві факти', () => {
  it('сайт і Android показують той самий список', () => {
    const kt = readFileSync(KT, 'utf8');
    const android = [...kt.matchAll(/^ {4}"(.*)",$/gm)].map((m) => m[1]);
    expect(android).toEqual([...FACTS]);
  });

  it('без повторів, коротко й з емодзі наприкінці', () => {
    expect(new Set(FACTS).size).toBe(FACTS.length);
    expect(FACTS.length).toBeGreaterThanOrEqual(100);
    for (const f of FACTS) {
      expect(f.length, f).toBeLessThanOrEqual(120);
      expect(/\p{Extended_Pictographic}️?$/u.test(f) || /0️⃣$/u.test(f), f).toBe(true);
    }
  });
});
