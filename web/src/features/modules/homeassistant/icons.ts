/** Bootstrap icon (without the "bi-" prefix) per notice type of Home Assistant; unknown or empty types are neutral. */
const hintIcons: Record<string, string> = {
  rauch: 'fire',
  fenster: 'window',
  tuer: 'door-open',
  heizung: 'thermometer-half',
  internet: 'wifi-off',
  frost: 'snow',
  toner: 'printer',
  batterie: 'battery',
  backup: 'hdd',
  ignaz: 'robot',
  boiler: 'fire',
}

export const neutralHintIcon = 'info-circle'

export function hintIcon(type: string): string {
  // hasOwn: a type named "constructor" is no icon.
  return Object.hasOwn(hintIcons, type) ? hintIcons[type] : neutralHintIcon
}

export const rowIcons = {
  dishwasher: 'water',
  oven: 'thermometer-high',
  doorbell: 'bell',
  hotWater: 'droplet',
} as const

export const roomStatus = {
  window: { icon: 'window', label: 'Fenster offen' },
  boost: { icon: 'lightning-charge', label: 'Boost' },
  fault: { icon: 'exclamation-triangle', label: 'Störung' },
} as const
