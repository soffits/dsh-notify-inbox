export const TONES = ['ok', 'warn', 'bad', 'accent', 'violet', 'muted']

export const DEFAULT_DOMAINS = {
  general: { icon: 'bell' },
  mail: { icon: 'mail' },
  calendar: { icon: 'calendar' },
  money: { icon: 'wallet' },
  bills: { icon: 'receipt' },
  orders: { icon: 'package' },
  shopping: { icon: 'shopping-cart' },
  health: { icon: 'heart-pulse' },
  medication: { icon: 'pill' },
  food: { icon: 'utensils' },
  travel: { icon: 'plane' },
  weather: { icon: 'cloud-sun' },
  home: { icon: 'house' },
  people: { icon: 'users' },
  work: { icon: 'briefcase' },
  legal: { icon: 'scale' },
  learning: { icon: 'graduation-cap' },
  media: { icon: 'clapperboard' },
  games: { icon: 'gamepad-2' },
  news: { icon: 'newspaper' },
  safety: { icon: 'shield-alert' },
  upkeep: { icon: 'wrench' },
  system: { icon: 'server' },
  jobs: { icon: 'timer' },
  test: { icon: 'terminal' },
}

export function domainMap(configured = {}) {
  const out = { ...DEFAULT_DOMAINS }
  for (const [name, entry] of Object.entries(configured)) {
    const icon = typeof entry?.icon === 'string' && entry.icon !== '' ? entry.icon : out[name]?.icon
    const tone = TONES.includes(entry?.tone) ? entry.tone : undefined
    out[name] = tone === undefined ? { icon } : { icon, tone }
  }
  return out
}
