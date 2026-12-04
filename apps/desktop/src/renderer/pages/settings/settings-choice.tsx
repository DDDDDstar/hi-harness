import { ListBox } from '@heroui/react/list-box';
import { Select } from '@heroui/react/select';
import { useRef, useState, type ReactNode } from 'react';

export function SettingsChoice({
  label,
  value,
  options,
  placeholder,
  disabled = false,
  leading,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string; detail?: string; disabled?: boolean }[];
  placeholder?: string;
  disabled?: boolean;
  leading?: ReactNode;
  onChange(value: string): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLDialogElement>();
  return (
    <Select
      aria-label={label}
      className="settings-choice"
      value={value || null}
      variant="secondary"
      isDisabled={disabled}
      {...(placeholder && { placeholder })}
      onOpenChange={(open) => {
        if (open) setPortal(trigger.current?.closest('dialog') ?? undefined);
      }}
      onChange={(key) => {
        if (typeof key === 'string') onChange(key);
      }}
    >
      <Select.Trigger ref={trigger}>
        {leading}
        <Select.Value>
          {({ isPlaceholder, selectedText, defaultChildren }) =>
            isPlaceholder ? defaultChildren : selectedText
          }
        </Select.Value>
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover
        placement="bottom end"
        isNonModal
        className="settings-choice-popover"
        {...(portal && { boundaryElement: portal, UNSTABLE_portalContainer: portal })}
      >
        <ListBox>
          {options.map((option) => (
            <ListBox.Item
              key={option.value}
              id={option.value}
              textValue={option.label}
              isDisabled={option.disabled === true}
            >
              <span className="settings-choice-copy">
                {option.label}
                {option.detail && <small>{option.detail}</small>}
              </span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}
