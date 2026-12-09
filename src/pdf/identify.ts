// Identité d'un livre PDF : un PDF n'a souvent ni titre ni auteur dans ses métadonnées.
// On cherche l'ISBN dans le texte (page de copyright, 4e de couverture), puis on demande la
// notice du livre à la BnF (gratuit, sans clé, autorisé depuis le navigateur). À défaut :
// métadonnées du PDF, puis nom du fichier.

import { isbnFrom } from '../meta.ts'

export interface Identity {
  title: string
  subtitle?: string
  authors: string[]
  isbn?: string
  publisher?: string
  date?: string
  subjects?: string[]
}

/** ISBN valide trouvé dans un texte, de préférence après la mention « ISBN ». */
export function isbnInText(text: string): string | null {
  for (const m of text.matchAll(/ISBN[^0-9]{0,15}([0-9][0-9\s\-–.]{8,20}[0-9Xx])/gi)) {
    const isbn = isbnFrom(m[1])
    if (isbn) return isbn
  }
  return null
}

/**
 * Titre et auteur d'après le nom du fichier : « Titre -- Auteur -- … » (forme courante des
 * bibliothèques en ligne), « Auteur - Titre », ou le nom tel quel. L'ISBN éventuel est rendu à part.
 */
export function fromFileName(name: string): Identity {
  const base = name
    .replace(/\.pdf$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const isbn = isbnFrom(base.match(/isbn(?:13|10)?\s*([0-9Xx\-]{10,17})/i)?.[1] ?? '') ?? undefined
  const parts = base.split(/\s+--\s+/)
  if (parts.length >= 2) {
    const authors = parts[1]
      .split(/\s*[,;]\s*/)
      .map((a) => a.trim())
      .filter(Boolean)
      .slice(0, 1) // « Bell Hooks, Gloria Watkins » : le second est souvent le vrai nom du premier
    return { title: parts[0].replace(/\s+-\s+/, ' : '), authors, isbn }
  }
  const dash = base.split(/\s+-\s+/)
  if (dash.length === 2) return { title: dash[1], authors: [dash[0]], isbn }
  return { title: base, authors: [], isbn }
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')

function fields(xml: string): Map<string, [string, string][][]> {
  const out = new Map<string, [string, string][][]>()
  for (const m of xml.matchAll(/<(?:\w+:)?datafield\b[^>]*\btag="(\d{3})"[^>]*>([\s\S]*?)<\/(?:\w+:)?datafield>/g)) {
    const subs = [...m[2].matchAll(/<(?:\w+:)?subfield\b[^>]*\bcode="(.)"[^>]*>([\s\S]*?)<\/(?:\w+:)?subfield>/g)].map(
      (s) => [s[1], decode(s[2]).trim()] as [string, string],
    )
    out.set(m[1], [...(out.get(m[1]) ?? []), subs])
  }
  return out
}

export const bnfUrl = (isbn: string) =>
  `https://catalogue.bnf.fr/api/SRU?version=1.2&operation=searchRetrieve&recordSchema=unimarcXchange&maximumRecords=1&query=${encodeURIComponent(`bib.isbn all "${isbn}"`)}`

/** Notice BnF (UNIMARC) : titre, sous-titre, auteurs, éditeur, année, sujets. Null si absente. */
export function parseBnfRecord(xml: string, isbn: string): Identity | null {
  if (!/numberOfRecords>\s*[1-9]/.test(xml)) return null
  const f = fields(xml)
  const sub = (tag: string, code: string) => f.get(tag)?.[0]?.find(([c]) => c === code)?.[1]
  const title = sub('200', 'a')
  if (!title) return null
  // auteurs principaux et co-auteurs (fonction 070 « auteur », ou non précisée) ; pas les traducteurs
  const authors = ['700', '701']
    .flatMap((t) => f.get(t) ?? [])
    .filter((s) => {
      const roles = s.filter(([c]) => c === '4').map(([, v]) => v)
      return roles.length === 0 || roles.includes('070')
    })
    .map((s) => {
      const last = s.find(([c]) => c === 'a')?.[1] ?? ''
      const first = s.find(([c]) => c === 'b')?.[1] ?? ''
      return `${first} ${last}`.trim()
    })
    .filter(Boolean)
  const pub = f.get('214')?.[0] ?? f.get('210')?.[0]
  const subjects = (f.get('606') ?? []).map((s) => s.filter(([c]) => 'axyz'.includes(c)).map(([, v]) => v).join(' -- ')).filter(Boolean)
  return {
    title,
    subtitle: sub('200', 'e'),
    authors: [...new Set(authors)],
    isbn,
    publisher: pub?.find(([c]) => c === 'c')?.[1],
    date: pub?.find(([c]) => c === 'd')?.[1]?.match(/\d{4}/)?.[0],
    subjects: subjects.length ? subjects : undefined,
  }
}
