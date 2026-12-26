// Bringing his MobaXterm sessions in, rather than typing eight boxes in by hand.
//
// What it draws is what main read out of his own session file: a name, who the session signs in as and
// where, and what Berth found for its key. **No path is ever drawn here**, because a path to a file on this
// PC is one of the things a page may never be told (plan B2.7): main holds them and does the opening.
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from './button';
import { Glyph } from './glyphs';
import type { MobaImport, MobaRow } from '../common/ipc';

// What a row's key means for the box that would be made from it, in his words rather than in states.
function keySaid(r: MobaRow): { glyph: 'keyfile' | 'key' | 'fix'; words: string; tone: string } {
  if (r.key === 'ready') return { glyph: 'keyfile', words: 'its key comes with it', tone: 'ok' };
  if (r.key === 'locked') return { glyph: 'key', words: 'its key wants a passphrase', tone: 'hint' };
  return { glyph: 'fix', words: 'no key file: Berth makes one, and its line has to go on the box', tone: 'hint' };
}

export function MobaDialog(props: {
  m: MobaImport;
  onPassphrase(text: string): void;
  onImport(pick: number[]): void;
  onCancel(): void;
}) {
  const m = props.m;
  // Everything that is not already here is ticked when the list opens: the common press is "all of them",
  // and a box he already has is the one he does not want twice.
  const [ticked, setTicked] = useState<number[]>([]);
  const [pass, setPass] = useState('');
  const [started, setStarted] = useState(false);
  const out = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!started && m.rows.length > 0) {
      setTicked(m.rows.filter((r) => !r.already).map((r) => r.n));
      setStarted(true);
    }
  }, [m.rows.length, started]);
  useEffect(() => out.current?.focus(), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !m.adding) props.onCancel();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [m.adding]);

  const locked = m.rows.filter((r) => r.key === 'locked').length;
  const flip = (n: number): void => setTicked(ticked.includes(n) ? ticked.filter((x) => x !== n) : [...ticked, n]);
  const all = m.rows.length > 0 && ticked.length === m.rows.length;

  return (
    <div class="scrim">
      <div class="dialog dlg-moba" id="moba-import" role="dialog" aria-modal="true" aria-labelledby="moba-title">
        <h1 id="moba-title"><Glyph name="boxes" />Bring in your MobaXterm sessions</h1>
        {m.fault !== '' ? (
          <p class="said" id="moba-fault"><span class="check check-fix"><Glyph name="fix" />{m.fault}</span></p>
        ) : (
          <>
            <p class="said quiet" id="moba-from">
              {m.file === '' ? 'Reading' : `From ${m.file}`}: {m.rows.length} {m.rows.length === 1 ? 'session' : 'sessions'}
              {m.reading ? ', opening their keys' : ''}
            </p>
            <div class="moba-rows" id="moba-rows" role="group" aria-label="The sessions found">
              {m.rows.map((r) => {
                const said = keySaid(r);
                const on = ticked.includes(r.n);
                return (
                  <label class={`moba-row${r.already ? ' moba-already' : ''}`} key={r.n} data-row={r.name}>
                    {/* The app's own tick, not the browser's: the page allows no picture but Berth's own
                        files, so a checkbox left bare draws a white box from nowhere. */}
                    <span class="moba-tick">
                      <input type="checkbox" checked={on} disabled={m.adding} data-tick={r.name} onChange={() => flip(r.n)} />
                      <span class="tickbox"><Glyph name="check" /></span>
                    </span>
                    <span class="moba-name">{r.name}</span>
                    <span class="moba-who mono">{r.who}</span>
                    {r.folder !== '' && <span class="moba-folder">{r.folder}</span>}
                    <span class={`check check-${said.tone === 'ok' ? 'ok' : 'hint'} moba-key`}><Glyph name={said.glyph} />{said.words}</span>
                    {/* What MobaXterm already knows about the box itself. With it, the box opens without
                        being asked to prove who it is: that answer is his, made the day he first connected
                        to it, and Berth checked their own key against their own fingerprint before taking
                        it. Without it the box is checked the usual way, which is no worse than today. */}
                    <span class={`check check-${r.known ? 'ok' : 'hint'} moba-who`}>
                      <Glyph name={r.known ? 'identity' : 'fix'} />
                      {r.known ? 'its identity comes with it, checked' : 'no identity on file: Berth checks it once'}
                    </span>
                    {r.already && <span class="check check-hint moba-same">you already have this box</span>}
                  </label>
                );
              })}
            </div>
            {locked > 0 && (
              <label class="field moba-pass" id="moba-passphrase">
                <span class="field-label">A passphrase for the {locked === 1 ? 'key that wants one' : `${locked} keys that want one`}</span>
                <span class="input sized" style={{ '--w': '28ch' }}>
                  <input
                    type="password"
                    autocomplete="off"
                    spellcheck={false}
                    value={pass}
                    disabled={m.adding || m.reading}
                    data-field="moba-passphrase"
                    onInput={(e) => setPass((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); props.onPassphrase(pass); } }}
                  />
                </span>
                <Button id="moba-try" glyph="key" onClick={() => props.onPassphrase(pass)}>Try it</Button>
              </label>
            )}
            {m.done !== '' && <p class="said" id="moba-done"><span class="check check-ok"><Glyph name="check" />{m.done}</span></p>}
          </>
        )}
        <div class="dlg-actions">
          <Button id="moba-cancel" glyph="back" kbd="Esc" hold={out} onClick={props.onCancel}>{m.done === '' ? 'Not now' : 'Done'}</Button>
          {m.fault === '' && m.done === '' && (
            <>
              <Button id="moba-all" glyph="check" onClick={() => setTicked(all ? [] : m.rows.map((r) => r.n))}>{all ? 'None' : 'All'}</Button>
              <Button id="moba-add" tone="go" glyph="plus" onClick={() => props.onImport([...ticked].sort((a, b) => a - b))}>
                {m.adding ? 'Adding' : `Add ${ticked.length} ${ticked.length === 1 ? 'box' : 'boxes'}`}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
