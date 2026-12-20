import { Button, LoadingIndicator, SettingsGroup, SettingsRow, Switch } from '@peak-os/ui';
import { Volume2 } from 'lucide-react';
import { useSound } from './useSound';
import styles from './SoundPage.module.css';

export function SoundPage({ active, detailOpen }: { active: boolean; detailOpen: boolean }) {
  const { panel, status, draft, writeError, refresh, changeSound } = useSound(active, detailOpen);
  const state = status.phase === 'ready' ? status.state : undefined;
  const percent = draft.volumePercent ?? state?.volumePercent;
  const percentText = percent === undefined ? undefined : `${percent}%`;
  const muted = draft.muted ?? state?.muted ?? false;

  return (
    <div className={styles.page} data-settings-page hidden={!active} ref={panel}>
      <header className={styles.heading}>
        <span className={styles.icon}>
          <Volume2 size={25} aria-hidden="true" />
        </span>
        <h1 tabIndex={-1}>Sound</h1>
      </header>
      <SettingsGroup>
        <SettingsRow className={styles.row}>
          <div className={styles.label}>
            <label htmlFor="output-volume">Output volume</label>
            {percentText && (
              <span aria-hidden="true">
                {percentText}
                {muted && ' · Muted'}
              </span>
            )}
          </div>
          <input
            className={styles.slider}
            id="output-volume"
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.min(percent ?? 0, 100)}
            aria-valuetext={muted ? `${percentText}, muted` : percentText}
            disabled={!state}
            onChange={(event) => changeSound({ volumePercent: event.currentTarget.valueAsNumber })}
          />
        </SettingsRow>
        <SettingsRow className={styles.muteRow}>
          <strong>Mute output</strong>
          <Switch
            label="Mute output"
            checked={muted}
            disabled={!state}
            onCheckedChange={(checked) => changeSound({ muted: checked })}
          />
        </SettingsRow>
        {writeError && (
          <SettingsRow>
            <span className={styles.error} role="alert">
              {writeError}
            </span>
          </SettingsRow>
        )}
        {status.phase === 'loading' && (
          <SettingsRow>
            <LoadingIndicator label="Reading output volume…" />
          </SettingsRow>
        )}
        {status.phase === 'unavailable' && (
          <SettingsRow className={styles.notice}>
            <span role="alert">Output volume unavailable</span>
            <Button onClick={() => void refresh()}>Try again</Button>
          </SettingsRow>
        )}
      </SettingsGroup>
    </div>
  );
}
