// File d'attente des voix d'un livre : le serveur en génère une à la fois, dans l'ordre des demandes.

import type { AudioStatus, VoiceStatus } from './narrator'

export const isBusy = (s?: Pick<VoiceStatus, 'state'> | null) => s?.state === 'queued' || s?.state === 'running'

/** Voix en génération puis en attente, dans l'ordre où le serveur les traitera. */
export function generationQueue(status: AudioStatus): string[] {
  const rank = (v: string) => (status[v].state === 'running' ? 0 : (status[v].queuedAt ?? status[v].jobCreatedAt))
  return Object.keys(status)
    .filter((v) => isBusy(status[v]))
    .sort((a, b) => rank(a) - rank(b))
}

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`)

/** « La voix Hélène est déjà en génération. » : ce qui existe avant d'ajouter une voix. */
export function existingLabel(status: AudioStatus, others: string[], name: (id: string) => string): string {
  const queue = generationQueue(status).filter((v) => others.includes(v))
  if (queue.length === 1) return `La voix ${name(queue[0])} est déjà en génération.`
  if (queue.length) return `Les voix ${list(queue.map(name))} sont déjà en génération ou en attente.`
  if (others.length === 1) return `L'audio de ce livre existe déjà avec la voix ${name(others[0])}.`
  return `L'audio de ce livre existe déjà avec les voix ${list(others.map(name))}.`
}
