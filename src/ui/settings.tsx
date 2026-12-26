// The settings. It is short on purpose: a setting exists here only where leaving it to a default would be
// wrong for him, never because an app of this kind usually has one. Three today: where downloads land, how
// big the list's text starts, and bringing his MobaXterm sessions in, which is here because this is where he
// looked for it.
//
// It is built from the same dialog the rest of the app uses, not from a screen of its own (BUILD-RULES 2.13).

import { Button } from './button';
import { useEffect, useRef } from 'preact/hooks';
import type { AppSettings } from '../common/ipc';
import { SectionHead } from './boxdialogs';
import { Glyph } from './glyphs';

export function SettingsDialog(props: {
  settings: AppSettings;
  downloadsNow: string;
  onPick(): void;
  onDefault(): void;
  onAsk(): void; // ask where each download lands again, after "Always download here" (F6)
  onSize(size: number): void;
  onImport(): void;
  onChangePassword(): void;
  onClose(): void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const chosen = props.settings.downloads !== '';
  const sizes = [0.85, 1, 1.15, 1.3, 1.5];
  const size = props.settings.paneSize || 1;
  return (
    <div class="scrim">
      <div class="dialog dlg-settings" id="settings" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <h1 id="settings-title"><Glyph name="settings" />Settings</h1>

        <section class="sect">
          <SectionHead glyph="bring" title="Where downloads land" />
          {/* The folder itself, which is a value and not a sentence: it is what the setting is set to. */}
          <p class="said" id="settings-downloads" data-value="yes">{props.downloadsNow}</p>
          {/* One line a section. The warning is the half he cannot work out for himself, so it is the half
              that stays whole. */}
          <p class="said quiet" id="settings-downloads-why">
            {chosen ? 'Everything brought over lands here' : "Berth's own folder, made when the first file arrives"}. A folder that syncs sends every file with it.
          </p>
          {props.settings.downloadsAlways && <p class="said quiet" id="settings-downloads-always">Downloads go here with nothing asked</p>}
          <div class="dlg-actions settings-actions">
            {props.settings.downloadsAlways && <Button id="settings-downloads-ask" glyph="download" onClick={props.onAsk}>Ask every time</Button>}
            <Button id="settings-downloads-default" glyph="back" disabled={!chosen} onClick={props.onDefault}>Use Berth's own folder</Button>
            <Button id="settings-downloads-pick" tone="go" glyph="folder" onClick={props.onPick}>Choose a folder</Button>
          </div>
        </section>

        {/* Plan D1. The one secret that opens every key in the list, and until now the only one with no way to
            change it: a password that had been seen meant a new list with every key carried across by hand. */}
        <section class="sect">
          <SectionHead glyph="lock" title="The password on your key list" />
          <p class="said quiet" id="settings-password-why">
            It opens every key Berth holds. An older backup still needs the password it was saved under.
          </p>
          <div class="dlg-actions settings-actions">
            <Button id="settings-password-change" glyph="lock" onClick={props.onChangePassword}>Change password</Button>
          </div>
        </section>

        <section class="sect">
          <SectionHead glyph="zoom" title="How big a new tab's file list starts" />
          <p class="said quiet" id="settings-size-why">
            Ctrl with plus, minus or nought still changes one tab on its own.
          </p>
          <div class="size-row" id="settings-sizes" role="group" aria-label="How big a new tab's file list starts">
            {sizes.map((s) => (
              <button
                key={s}
                type="button"
                class={`size-btn ${Math.abs(size - s) < 0.001 ? 'on' : ''}`}
                id={`settings-size-${Math.round(s * 100)}`}
                aria-pressed={Math.abs(size - s) < 0.001}
                onClick={() => props.onSize(s)}
              >
                {Math.round(s * 100)}%
              </button>
            ))}
          </div>
        </section>

        {/* Where he went looking for it, twice, which is the only argument that counts: the line stays in
            the Boxes menu as well, where the boxes themselves are. */}
        <section class="sect">
          <SectionHead glyph="boxes" title="Your boxes from MobaXterm" />
          <p class="said quiet" id="settings-moba-why">
            Reads your MobaXterm session file and offers its sessions with a tick each. No password is ever
            read from it.
          </p>
          <div class="dlg-actions settings-actions">
            <Button id="settings-moba" tone="go" glyph="boxes" onClick={props.onImport}>Bring sessions in</Button>
          </div>
        </section>

        <div class="dlg-actions">
          <Button id="settings-close" tone="go" hold={close} onClick={props.onClose}>Done</Button>
        </div>
      </div>
    </div>
  );
}
