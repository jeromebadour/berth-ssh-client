import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { BUDGET, meterLine, type SlowestReaction, type Worst } from '../src/main/meter';

// The one line a session writes about itself on the way out.
//
// The meter shouts when a promise is broken and used to say nothing at all when they were kept, so a week
// of use left nothing behind to look at. What is held here is that the line carries every number the meter
// keeps, each against the budget it is judged by: a line that says a number without saying what it should
// have been is a number nobody can act on, and that was the whole fault with the one the log already had.
const none: Worst = { mainDelayMs: 0, viewTaskMs: 0, reactionMs: 0, tabSwitchMs: 0, startMs: 0 };

test('every number the meter keeps is in the line, each beside its own budget', () => {
  const line = meterLine({ ...none, startMs: 412, mainDelayMs: 7, viewTaskMs: 63, reactionMs: 41, tabSwitchMs: 88 }, null);
  for (const [key, budget] of Object.entries(BUDGET)) {
    assert.ok(line.includes(`${key} `), `${key} is not in the line at all: ${line}`);
    assert.ok(line.includes(`/${budget}`), `${key} is there without the budget it is judged by: ${line}`);
  }
  assert.ok(line.includes('startMs 412/2000'), line);
  assert.ok(line.includes('tabSwitchMs 88/100'), line);
});

test('a number is rounded rather than written out to the atom', () => {
  assert.ok(meterLine({ ...none, startMs: 1, mainDelayMs: 7.4917 }, null).includes('mainDelayMs 7/50'));
});

test('where the slowest reaction went is said when there was one, and nothing is invented when there was not', () => {
  const slow: SlowestReaction = { view: 3, kind: 'keydown', waitMs: 12, handlerMs: 4, paintMs: 30 };
  const line = meterLine({ ...none, startMs: 100 }, slow);
  assert.ok(line.includes('slowest reaction: keydown in tab 3'), line);
  assert.ok(line.includes('12 before its handlers'), line);
  assert.ok(line.includes('30 to the painted frame'), line);
  assert.ok(!meterLine({ ...none, startMs: 100 }, null).includes('slowest'), 'it invented a slowest reaction out of nothing');
});

test('the window is called the window and not tab 0, because there is no tab 0', () => {
  const line = meterLine({ ...none, startMs: 100 }, { view: 0, kind: 'click', waitMs: 1, handlerMs: 1, paintMs: 1 });
  assert.ok(line.includes('in the window'), line);
  assert.ok(!line.includes('tab 0'), line);
});
