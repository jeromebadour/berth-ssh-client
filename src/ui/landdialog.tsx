// Berth's own folder chooser (F6, his, 2026-12-22), drawn as the mockup he took: lines joining each folder to
// its parent, a glyph and a muted colour a kind, the path a field he can type in, New folder, and for a
// download "Always download here". Main holds the folders; this draws what it is told and answers with a
// row's place in that list (plan B2.7).

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { LandShown } from '../common/ipc';
import { Button } from './button';
import { Glyph } from './glyphs';

type Say = (c: { do: 'pick' | 'toggle' | 'open' | 'shut'; at: number } | { do: 'type' | 'name'; text: string } | { do: 'always' | 'naming'; on: boolean } | { do: 'go' | 'cancel' }) => void;

export function LandDialog(props: { shown: LandShown; say: Say }) {
  const s = props.shown;
  const [typed, setTyped] = useState(s.path);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const tree = useRef<HTMLDivElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const here = s.rows.findIndex((r) => r.here);

  // The field shows where it stands, except while he is typing in it.
  useEffect(() => {
    if (!editing) setTyped(s.path);
  }, [s.path, s.seq, editing]);
  useEffect(() => {
    if (!s.naming) setName('');
    else nameField.current?.focus();
  }, [s.naming]);
  useEffect(() => tree.current?.focus(), []);
  // The folder it stands in is kept in view, so moving with the keys never walks off the edge.
  useLayoutEffect(() => {
    tree.current?.querySelector('.land-row.here')?.scrollIntoView({ block: 'nearest' });
  }, [here, s.seq]);

  // Escape is the chooser's while it is up, and nothing under it (the settings) hears it. Taken before the
  // first paint and not after: an Escape in the moment between the two reached the settings and closed them
  // (smoke, 2026-12-22).
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (s.naming) props.say({ do: 'naming', on: false });
      else props.say({ do: 'cancel' });
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [s.naming]);

  const onTreeKey = (e: KeyboardEvent): void => {
    if (here < 0) return;
    const row = s.rows[here]!;
    if (e.key === 'ArrowDown' && here + 1 < s.rows.length) props.say({ do: 'pick', at: here + 1 });
    else if (e.key === 'ArrowUp' && here > 0) props.say({ do: 'pick', at: here - 1 });
    else if (e.key === 'ArrowRight' && row.more && !row.open) props.say({ do: 'open', at: here });
    else if (e.key === 'ArrowLeft' && row.open) props.say({ do: 'shut', at: here });
    else if (e.key === 'Enter') props.say({ do: 'go' });
    else return;
    e.preventDefault();
  };

  return (
    <div class="scrim">
      <div class="dialog wide dlg-main" id="land" role="dialog" aria-modal="true" aria-labelledby="land-title">
        <h1 id="land-title"><Glyph name={s.purpose === 'download' ? 'download' : 'folder'} />{s.title}</h1>
        <input
          class="land-path"
          id="land-path"
          value={typed}
          spellcheck={false}
          aria-label="Folder"
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onInput={(e) => setTyped((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            // What the field holds now, not what the last drawing held: a press that follows the typing at once
            // comes before the redraw.
            props.say({ do: 'type', text: (e.currentTarget as HTMLInputElement).value });
            tree.current?.focus();
          }}
        />
        <div class="land-tree" id="land-tree" ref={tree} tabIndex={0} role="tree" onKeyDown={onTreeKey}>
          {s.rows.map((r, i) => (
            <>
              {i > 0 && r.group !== s.rows[i - 1]!.group && <div class="land-sep" />}
              <div
                class={`land-row${r.here ? ' here' : ''}`}
                role="treeitem"
                aria-selected={r.here}
                aria-expanded={r.more ? r.open : undefined}
                data-at={i}
                data-name={r.name}
                onPointerDown={(e) => {
                  if ((e.target as Element).closest('.land-chev')) return;
                  props.say({ do: 'pick', at: i });
                }}
                onDblClick={() => r.more && props.say({ do: 'toggle', at: i })}
              >
                {r.runs.map((run) => <span class={`land-g${run ? ' run' : ''}`} />)}
                <span class={`land-g ${r.last ? 'corner' : 'tee'}`}>
                  {r.more && (
                    <span class={`land-chev${r.open ? ' open' : ''}`} onPointerDown={(e) => { e.preventDefault(); props.say({ do: 'toggle', at: i }); }}>
                      <Glyph name="chevron" />
                    </span>
                  )}
                </span>
                <span class={`land-ico k-${r.kind}`}><Glyph name={r.glyph} /></span>
                <span class="land-name">{r.name}</span>
                {r.fault !== '' && <span class="land-fault">{r.fault}</span>}
              </div>
              {r.here && s.naming && (
                <div class="land-row land-naming">
                  {[...r.runs, !r.last].map((run) => <span class={`land-g${run ? ' run' : ''}`} />)}
                  <span class="land-g corner" />
                  <span class="land-ico k-folder"><Glyph name="folder" /></span>
                  <input
                    id="land-name"
                    ref={nameField}
                    class="land-name-field"
                    value={name}
                    maxLength={120}
                    spellcheck={false}
                    aria-label="New folder name"
                    onInput={(e) => setName((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      // The field sits inside the tree, where Enter means Download here and the arrows move:
                      // its keys are its own, or naming a folder would land the download before it existed.
                      e.stopPropagation();
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      props.say({ do: 'name', text: (e.currentTarget as HTMLInputElement).value });
                    }}
                  />
                </div>
              )}
            </>
          ))}
        </div>
        <p class={`land-said${s.fault !== '' ? ' bad' : ''}`} id="land-fault" role="status">{s.fault}</p>
        {s.purpose === 'download' && (
          <label class="pl-keep visit-key">
            <input type="checkbox" id="land-always" checked={s.always} onChange={() => props.say({ do: 'always', on: !s.always })} />
            <span class="tickbox"><Glyph name="check" /></span>
            <span class="pl-keep-words">Always download here</span>
          </label>
        )}
        <div class="dlg-actions gap-top">
          <Button id="land-new" glyph="newFolder" onClick={() => props.say({ do: 'naming', on: !s.naming })}>New folder</Button>
          <span class="land-space" />
          <Button id="land-cancel" glyph="close" kbd="Esc" onClick={() => props.say({ do: 'cancel' })}>Cancel</Button>
          <Button id="land-go" tone="go" glyph={s.purpose === 'download' ? 'download' : 'ok'} onClick={() => props.say({ do: 'go' })}>
            {s.purpose === 'download' ? 'Download here' : 'Use this folder'}
          </Button>
        </div>
      </div>
    </div>
  );
}
