import { useState } from 'react';
import type { VoiceMode } from '../../../../packages/shared/src/api.ts';
import { adminApi } from '../data.ts';
import { useLang } from '../i18n.tsx';

/** Two buttons: Free or Paid. One click saves the choice right away. */
export function VoiceSwitch({ value, onChange }: { value: VoiceMode; onChange: (mode: VoiceMode) => void }) {
  const { t } = useLang();
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const choose = async (voiceMode: VoiceMode) => {
    if (voiceMode === value) return;
    setSaving(true);
    setMsg(null);
    try {
      await adminApi('/admin/settings/voice', { method: 'PUT', body: { voiceMode } });
      onChange(voiceMode); // Only move the switch once the server has saved it.
      setMsg({ ok: true, text: t.saved });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const option = (mode: VoiceMode, name: string, hint: string) => (
    <button type="button" className="voice-option" aria-pressed={value === mode} disabled={saving} onClick={() => void choose(mode)}>
      <b>{name}</b>
      <span>{hint}</span>
    </button>
  );

  return (
    <fieldset className="stack">
      <legend>{t.voiceTitle}</legend>
      <div className="voice-switch">
        {option('free', t.voiceFree, t.voiceFreeHint)}
        {option('paid', t.voicePaid, t.voicePaidHint)}
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'alert'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </fieldset>
  );
}
