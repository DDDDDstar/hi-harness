import { t } from '../../i18n/locale.js';

const memoryTypeKeys = {
  observation: 'desktop.memory.fact',
  experience: 'desktop.memory.experience',
  reflection: 'desktop.memory.inference',
  user: 'desktop.memory.preference',
} as const;

export type MemoryTypeFilter = keyof typeof memoryTypeKeys | 'all';

export function memoryTypeLabel(type: keyof typeof memoryTypeKeys) {
  return t(memoryTypeKeys[type]);
}

export function memoryTypeOptions() {
  return Object.entries(memoryTypeKeys).map(([value, key]) => ({ value, label: t(key) }));
}

export function memoryTypeFilterOptions() {
  return [{ value: 'all', label: t('desktop.memory.allTypes') }, ...memoryTypeOptions()];
}
