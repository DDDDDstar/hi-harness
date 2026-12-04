import { Radio } from '@heroui/react/radio';
import { RadioGroup } from '@heroui/react/radio-group';
import { Label } from '@heroui/react/label';
import { Icon } from '../../ui/components.js';
import { useId } from 'react';
import {
  desktopAccentChoices,
  desktopAccents,
  setDesktopAccent,
  setDesktopColorMode,
  useDesktopAccent,
  useDesktopColorMode,
} from '../../app/desktop-color-mode.js';
import { t } from '../../i18n/locale.js';
import { SettingsFormRow } from './settings-form-row.js';
import { UiSwitch } from '../../ui/ui-switch.js';

export function AppearanceSettings() {
  const mode = useDesktopColorMode();
  const labelId = useId();
  const accentId = useId();
  const accent = useDesktopAccent();

  return (
    <>
      <SettingsFormRow
        className="appearance-settings"
        label={t('settings.appearance.darkMode')}
        labelId={labelId}
        action={
          <UiSwitch
            checked={mode === 'dark'}
            aria-labelledby={labelId}
            onClick={() => setDesktopColorMode(mode === 'dark' ? 'light' : 'dark')}
          />
        }
      />
      <SettingsFormRow
        labelId={accentId}
        label={t('settings.appearance.accent')}
        action={
          <RadioGroup
            aria-labelledby={accentId}
            orientation="horizontal"
            value={accent}
            onChange={setDesktopAccent}
            className="appearance-accents"
          >
            {desktopAccentChoices.map((choice) => (
              <Radio key={choice} value={choice}>
                <Radio.Content
                  className="appearance-swatch"
                  data-ui-tooltip={t(`settings.appearance.accent.${choice}`)}
                  style={{
                    backgroundColor: `var(--${desktopAccents[choice][0]})`,
                    color: `var(--${desktopAccents[choice][1]})`,
                  }}
                >
                  <Label className="visually-hidden">
                    {t(`settings.appearance.accent.${choice}`)}
                  </Label>
                  {accent === choice && <Icon name="check" />}
                </Radio.Content>
              </Radio>
            ))}
          </RadioGroup>
        }
      />
    </>
  );
}
