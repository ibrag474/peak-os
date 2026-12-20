import { useEffect, useId, useState } from 'react';
import { Button, Dialog, LoadingIndicator, SettingsGroup, SettingsRow } from '@peak-os/ui';
import { errorMessages, type DisplayMode, type DisplayOutput } from '@peak-os/contracts';
import { Monitor } from 'lucide-react';
import { displayApi } from '../../services/display-api';
import { useDisplay } from './useDisplay';
import styles from './DisplayPage.module.css';

function modeLabel(mode: DisplayMode) {
  const hz = mode.refreshMilliHz / 1000;
  return `${mode.width} × ${mode.height}${hz ? ` · ${hz} Hz` : ''}${mode.preferred ? ' (Preferred)' : ''}`;
}

function ResolutionControl({
  output,
  disabled,
  onApply,
}: {
  output: DisplayOutput;
  disabled: boolean;
  onApply: (modeId: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<{ current: string | null; mode: string }>();
  const current = output.currentModeId;
  const selected =
    draft?.current === current && output.modes.some((mode) => mode.id === draft.mode)
      ? draft.mode
      : current;
  const label =
    output.description && output.description !== output.id
      ? `${output.description} (${output.id})`
      : output.id;
  const canChange = Boolean(current && output.modes.length > 1);

  return (
    <SettingsRow className={styles.row}>
      <label htmlFor={id}>{label}</label>
      <div className={styles.modeControls}>
        <select
          id={id}
          aria-label={`Resolution for ${label}`}
          className={styles.select}
          value={selected ?? ''}
          disabled={disabled || !canChange}
          onChange={(event) => setDraft({ current, mode: event.currentTarget.value })}
        >
          {!current && <option value="">Current mode unavailable</option>}
          {output.modes.map((mode) => (
            <option key={mode.id} value={mode.id}>
              {modeLabel(mode)}
            </option>
          ))}
        </select>
        <Button
          disabled={disabled || !selected || selected === current || !canChange}
          onClick={() => {
            if (!selected) return;
            setDraft(undefined);
            onApply(selected);
          }}
        >
          Apply
        </Button>
      </div>
    </SettingsRow>
  );
}

function ResolutionPreview({
  expiresAt,
  busy,
  error,
  onFinish,
}: {
  expiresAt: number;
  busy: boolean;
  error?: string;
  onFinish: (action: 'keep' | 'revert') => void;
}) {
  const [seconds, setSeconds] = useState(() =>
    Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
  );
  useEffect(() => {
    const interval = window.setInterval(() => {
      setSeconds(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    }, 250);
    return () => window.clearInterval(interval);
  }, [expiresAt]);

  return (
    <Dialog
      title="Keep this resolution?"
      description="Your previous resolution will return automatically unless you keep the change."
      dismissible={!busy && seconds > 0}
      onClose={() => onFinish('revert')}
    >
      <p className={styles.countdown}>
        {seconds > 0 ? `Reverting in ${seconds} s` : 'Restoring previous resolution…'}
      </p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <Button data-dialog-focus disabled={busy || !seconds} onClick={() => onFinish('revert')}>
          Revert
        </Button>
        <Button variant="primary" disabled={busy || !seconds} onClick={() => onFinish('keep')}>
          Keep changes
        </Button>
      </div>
    </Dialog>
  );
}

export function DisplayPage({ active, detailOpen }: { active: boolean; detailOpen: boolean }) {
  const {
    panel,
    state,
    readError,
    writeError,
    brightnessDraft,
    modeBusy,
    refresh,
    changeBrightness,
    changeMode,
  } = useDisplay(active, detailOpen);
  const [selectedBacklight, setSelectedBacklight] = useState('');
  const backlights = state?.backlights;
  const backlight = backlights?.find(({ id }) => id === selectedBacklight) ?? backlights?.[0];
  const brightness =
    brightnessDraft?.deviceId === backlight?.id
      ? brightnessDraft?.brightnessPercent
      : backlight?.brightnessPercent;
  const trial = state?.trial;

  return (
    <div className={styles.page} data-settings-page hidden={!active} ref={panel}>
      <header className={styles.heading}>
        <span className={styles.icon}>
          <Monitor size={25} aria-hidden="true" />
        </span>
        <h1 tabIndex={-1}>Display</h1>
      </header>
      {readError && (
        <SettingsRow>
          <span className={styles.error} role="alert">
            {readError}
          </span>
          <Button onClick={() => void refresh()}>Try again</Button>
        </SettingsRow>
      )}
      {!state && !readError && <LoadingIndicator label="Reading display settings…" />}
      {state && (
        <>
          <section aria-labelledby="brightness-heading">
            <h2 id="brightness-heading">Brightness</h2>
            <SettingsGroup>
              {backlight ? (
                <>
                  {backlights && backlights.length > 1 && (
                    <SettingsRow className={styles.row}>
                      <label htmlFor="screen-backlight">Screen backlight</label>
                      <select
                        id="screen-backlight"
                        className={styles.select}
                        value={backlight.id}
                        disabled={Boolean(brightnessDraft)}
                        onChange={(event) => setSelectedBacklight(event.currentTarget.value)}
                      >
                        {backlights.map(({ id }) => (
                          <option value={id} key={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    </SettingsRow>
                  )}
                  <SettingsRow className={styles.row}>
                    <div className={styles.sliderLabel}>
                      <label htmlFor="screen-brightness">Screen brightness</label>
                      <span aria-hidden="true">{brightness}%</span>
                    </div>
                    <input
                      id="screen-brightness"
                      className={styles.slider}
                      type="range"
                      min={brightness === 0 ? 0 : 1}
                      max={100}
                      step={1}
                      value={brightness ?? 1}
                      aria-valuetext={`${brightness}%`}
                      disabled={!backlight.writable || modeBusy || Boolean(readError)}
                      onChange={(event) =>
                        changeBrightness({
                          deviceId: backlight.id,
                          brightnessPercent: Math.max(1, event.currentTarget.valueAsNumber),
                        })
                      }
                    />
                    {!backlight.writable && (
                      <span className={styles.notice}>{errorMessages.BACKLIGHT_DENIED}</span>
                    )}
                  </SettingsRow>
                </>
              ) : (
                <SettingsRow className={styles.notice}>
                  {backlights
                    ? 'No supported screen backlight was found.'
                    : 'Could not read screen brightness with brightnessctl.'}
                </SettingsRow>
              )}
            </SettingsGroup>
          </section>
          <section aria-labelledby="resolution-heading">
            <h2 id="resolution-heading">Resolution</h2>
            <SettingsGroup>
              {state.outputs?.length ? (
                state.outputs.map((output) => (
                  <ResolutionControl
                    key={output.id}
                    output={output}
                    disabled={modeBusy || Boolean(trial || readError || brightnessDraft)}
                    onApply={(modeId) =>
                      void changeMode(() => displayApi.preview({ outputId: output.id, modeId }))
                    }
                  />
                ))
              ) : (
                <SettingsRow className={styles.notice}>
                  {state.outputs
                    ? 'No active displays were found.'
                    : errorMessages.RESOLUTION_UNAVAILABLE}
                </SettingsRow>
              )}
              {state.rollbackFailed && (
                <SettingsRow>
                  <span className={styles.error} role="alert">
                    {errorMessages.MODE_ROLLBACK_FAILED}
                  </span>
                </SettingsRow>
              )}
            </SettingsGroup>
          </section>
        </>
      )}
      {writeError && !trial && !state?.rollbackFailed && (
        <p className={styles.error} role="alert">
          {writeError}
        </p>
      )}
      {active && trial && !readError && (
        <ResolutionPreview
          key={trial.id}
          expiresAt={trial.expiresAt}
          busy={modeBusy || Boolean(brightnessDraft)}
          error={writeError}
          onFinish={(action) => void changeMode(() => displayApi.finish(trial.id, action))}
        />
      )}
    </div>
  );
}
