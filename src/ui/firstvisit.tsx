// Signing in to a box with its password, as MobaXterm does (G1, 2026-12-21; it was decision O2's one-time
// first visit until then). It opens only for a box whose identity is pinned, so the machine on the other end
// has already shown it is the one he trusted. What is typed goes straight to main, is used for this sign-in,
// and is kept nowhere: not by this screen, not in the window's state, not on disk.
//
// One choice beside it, ticked: use a key from now on. Berth then puts its own key on the box in the same
// sign-in and proves it, so the morning's tabs and a reconnect need no password. Unticked, the box is asked
// for its password each time, as MobaXterm asks with no saved password.

import { Button } from './button';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { FirstVisitShown } from '../common/ipc';
import { Glyph } from './glyphs';

const WHY: Record<string, string> = {
  'no-password': 'A password has to be typed',
  'sign-in-failed': 'That password was not taken by the box',
  'asked-something-else': 'The box asked for something a password cannot answer',
  'identity-changed': 'The box showed an identity that is not the one pinned. Nothing was sent to it',
  'key-did-not-work': 'The key went on, but signing in with it did not work',
  'no-tab': 'Signed in, but no tab could be opened',
  refused: 'The box refused the connection',
  unreachable: 'The box could not be reached',
  'timed-out': 'The box did not answer in time',
  reset: 'The connection was cut',
  'closed-by-box': 'The box closed the connection',
  'weak-offer': 'The box offered only settings Berth refuses',
  protocol: 'Something went wrong before the box could be asked',
};

export function FirstVisitDialog(props: { shown: FirstVisitShown; away?: boolean; onGo(password: string, useKey: boolean): void; onAnswers(answers: string[]): void; onClose(): void }) {
  const [password, setPassword] = useState('');
  const [useKey, setUseKey] = useState(true);
  const [answers, setAnswers] = useState<string[]>([]);
  const firstAnswer = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const v = props.shown;
  const asking = v.phase === 'asking';
  const answering = v.phase === 'answering';
  const working = v.phase === 'visiting' || v.phase === 'proving';
  // One field per question, kept for as long as the questions are on screen, so a redraw cannot take the
  // caret back from under his hands.
  useEffect(() => {
    if (answering) {
      setAnswers(v.asked.map(() => ''));
      firstAnswer.current?.focus();
    }
  }, [answering, v.asked.length]);
  // Put away while he is in another tab (H1), it keeps what he typed and hears no key; brought back, the caret
  // is where he left off.
  const away = useRef(props.away === true);
  away.current = props.away === true;
  useEffect(() => {
    if (away.current) return;
    if (answering) firstAnswer.current?.focus();
    else if (asking) field.current?.focus();
    else if (!working) close.current?.focus();
  }, [v.phase, props.away]);
  // The password is dropped the moment it has been handed over, so it is not sitting in this window while the
  // visit runs, and not there at all once it is done.
  useEffect(() => {
    if (!asking) setPassword('');
  }, [v.phase]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !working && !away.current) props.onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [working]);

  return (
    <div class="scrim">
      <div class="dialog dlg-visit" id="first-visit" role="dialog" aria-modal="true" aria-labelledby="first-visit-title">
        <h1 id="first-visit-title"><Glyph name="lock" />Sign in to {v.name}</h1>

        {/* One line: who it signs in as and that the password is kept nowhere, or, when the box would not take
            it, that instead, or, while the box asks something of its own, that its words follow. A title and at
            most one line (BUILD-RULES 2.9). */}
        {asking && v.error !== '' ? (
          <p class="said problem" id="first-visit-why">{WHY[v.error] ?? WHY['protocol']}{v.detail ? ` (${v.detail})` : ''}</p>
        ) : answering ? (
          <p class="said" id="first-visit-asked-why">{v.name} asks, in its own words:</p>
        ) : (
          <p class="said" id="first-visit-what">
            As <b>{v.user}</b> at {v.addr}. The password is used for this sign-in and written down nowhere.
          </p>
        )}

        {asking && (
          <form
            class="visit-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (password !== '') props.onGo(password, useKey);
            }}
          >
            <label class="visit-label" for="first-visit-password"><Glyph name="lock" />Password</label>
            <input
              id="first-visit-password"
              class="visit-field"
              ref={field}
              type="password"
              value={password}
              autocomplete="off"
              spellcheck={false}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            />
            <label class="pl-keep visit-key" title="Berth puts its own key on the box in this sign-in, so the next ones need no password">
              <input type="checkbox" id="first-visit-use-key" checked={useKey} onChange={() => setUseKey(!useKey)} />
              <span class="tickbox"><Glyph name="check" /></span>
              <span class="pl-keep-words">Use a key from now on</span>
            </label>
            <div class="dlg-actions gap-top">
              <Button id="first-visit-cancel" glyph="close" onClick={props.onClose}>Cancel</Button>
              <Button id="first-visit-go" tone="go" type="submit" glyph="lock" disabled={password === ''}>Sign in</Button>
            </div>
          </form>
        )}

        {answering && (
          <form
            id="first-visit-questions"
            onSubmit={(e) => {
              e.preventDefault();
              props.onAnswers(v.asked.map((_, i) => answers[i] ?? ''));
            }}
          >
            {/* The box's own words, under the line that says they are its own. They are drawn as text and
                nothing else: never markup, never a link, because this screen is the window's and they are not. */}
            {v.asked.map((q, i) => (
              <label class="field" key={`${i}:${q.question}`}>
                <span class="said quiet" data-question={i}>{q.question}</span>
                <span class="input">
                  {q.show ? (
                    <input ref={i === 0 ? firstAnswer : null} id={`first-visit-answer-${i}`} type="text" autocomplete="off" spellcheck={false} value={answers[i] ?? ''} onInput={(e) => setAnswers((was) => was.map((a, j) => (j === i ? (e.target as HTMLInputElement).value : a)))} />
                  ) : (
                    /* The box wants this one hidden as it is typed, so it is drawn as a password is. */
                    <input ref={i === 0 ? firstAnswer : null} id={`first-visit-answer-${i}`} type="password" autocomplete="off" spellcheck={false} value={answers[i] ?? ''} onInput={(e) => setAnswers((was) => was.map((a, j) => (j === i ? (e.target as HTMLInputElement).value : a)))} />
                  )}
                </span>
              </label>
            ))}
            <div class="dlg-actions gap-top">
              <Button id="first-visit-answers-cancel" glyph="close" onClick={props.onClose}>Don't answer</Button>
              <Button id="first-visit-answers-go" tone="go" type="submit" glyph="check">Answer</Button>
            </div>
          </form>
        )}

        {working && (
          <p class="said" id="first-visit-working">
            <span class="wait-ring" />
            {v.phase === 'visiting' ? 'Signing in' : 'Putting the key on, and signing in with it alone to prove it'}
            {v.detail ? <span class="quiet"> ({v.detail})</span> : null}
          </p>
        )}

        {v.phase === 'done' && (
          <>
            <p class="said ok" id="first-visit-done">Signed in. The key is on {v.name} and works, so the next sign-in needs no password.</p>
            {v.said !== '' && <pre class="visit-said" id="first-visit-said">{v.said}</pre>}
          </>
        )}

        {v.phase === 'failed' && (
          <p class="said problem" id="first-visit-failed">{WHY[v.error] ?? WHY['protocol']}{v.detail ? ` (${v.detail})` : ''}</p>
        )}

        {!asking && !working && !answering && (
          <div class="dlg-actions gap-top">
            <Button id="first-visit-close" tone="go" hold={close} onClick={props.onClose}>Done</Button>
          </div>
        )}
      </div>
    </div>
  );
}
