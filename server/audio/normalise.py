"""Normalisation maison du texte envoyé à la voix Phonon (le texte affiché ne change pas).

Phonon lit le texte brut. Ces règles ne corrigent que ce qu'il lit mal, constaté à l'écoute
(voix Hélène, décembre 2026) : abréviations, chiffres romains après « chapitre », « tome »…,
années, symboles qui lui font perdre la fin de la phrase (§).
"""
from __future__ import annotations

import re

from num2words import num2words

MAJ = "A-ZÀ-ÖØ-ÞŒ"
ROMAIN = r"[IVXLCDM]+"


def romain(s: str) -> int | None:
    vals = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}
    if not re.fullmatch(r"M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})", s or "x"):
        return None
    total = 0
    for a, b in zip(s, s[1:] + " "):
        v = vals[a]
        total += -v if b != " " and vals[b] > v else v
    return total or None


def _cardinal(n: int) -> str:
    return num2words(n, lang="fr")


def _ordinal(n: int, fem: bool = False) -> str:
    if n == 1:
        return "première" if fem else "premier"
    return num2words(n, lang="fr", to="ordinal")


# Remplacements à motif fixe, dans l'ordre
SIMPLE: list[tuple[str, str]] = [
    (r"\bav\.\s*J\.-C\.", "avant Jésus-Christ"),
    (r"\bapr\.\s*J\.-C\.", "après Jésus-Christ"),
    (r"\bJ\.-C\.", "Jésus-Christ"),
    (r"\bc\.-à-d\.", "c'est-à-dire"),
    (r"\b[Oo]p\.\s*cit\.", "ouvrage cité"),
    (r"\b([Ii])bid\.", r"\1bidem"),
    (r"(?<![\w.])([Ii])d\.(?=\s|,|;|$)", r"\1dem"),
    (r"\b([Cc])f\.", r"\1onfère"),
    (r"\b([Pp])ar ex\.", r"\1ar exemple"),
    (r"\b([Ee])nv\.", r"\1nviron"),
    # titres devant un nom propre
    (r"\bM\.\s+et\s+Mme\b", "Monsieur et Madame"),
    (rf"\bMM\.\s+(?=[{MAJ}])", "Messieurs "),
    (rf"\bMlles\s+(?=[{MAJ}])", "Mesdemoiselles "),
    (rf"\bMlle\s+(?=[{MAJ}])", "Mademoiselle "),
    (rf"\bMmes\s+(?=[{MAJ}])", "Mesdames "),
    (rf"\bMme\s+(?=[{MAJ}])", "Madame "),
    (rf"\bM\.\s+(?=[{MAJ}])", "Monsieur "),
    (rf"\bMe\s+(?=[{MAJ}])", "Maître "),
    (rf"\bMgr\s+(?=[{MAJ}])", "Monseigneur "),
    (rf"\bDr\s+(?=[{MAJ}])", "docteur "),
    (rf"\bPr\s+(?=[{MAJ}])", "professeur "),
    # abréviations de renvoi, devant un numéro (chiffres ou romains)
    (r"\bchap\.\s*", "chapitre "),
    (r"\bpp\.\s*(?=\d)", "pages "),
    (r"\bp\.\s*(?=\d)", "page "),
    (r"\bvol\.\s*", "volume "),
    (rf"\bt\.\s*(?=\d|{ROMAIN}\b)", "tome "),
    (r"\béd\.\s*", "édition "),
    (r"\bart\.\s*(?=\d)", "article "),
    (r"\bfig\.\s*(?=\d)", "figure "),
    (r"\bv\.\s*(?=\d)", "vers "),
    (r"\bn°\s*", "numéro "),
    # symboles que Phonon ne lit pas (et qui lui font perdre la fin de la phrase)
    (r"§§\s*", "paragraphes "),
    (r"§\s*", "paragraphe "),
]

# Mots après lesquels un chiffre romain se lit comme un nombre : « acte I » -> « acte un »
DIVISIONS = r"(?:chapitre|tome|livre|acte|partie|volume|scène|chant|titre|section|annexe|article)s?"


def normaliser(t: str) -> str:
    fin = t.rstrip()[-1:] if t.strip() else ""
    for motif, rempl in SIMPLE:
        t = re.sub(motif, rempl, t)

    # « chapitre IV » -> « chapitre quatre »
    def div(m: re.Match) -> str:
        n = romain(m.group(2))
        return f"{m.group(1)} {_cardinal(n)}" if n else m.group(0)
    t = re.sub(rf"\b({DIVISIONS})\s+({ROMAIN})\b", div, t, flags=re.I)

    # « IIIe siècle » -> « troisième siècle », « Ier » -> « premier », « Ire » -> « première »
    def ordo(m: re.Match) -> str:
        n = romain(m.group(1))
        if not n:
            return m.group(0)
        return _ordinal(n, fem=m.group(2) in ("re", "ère"))
    # (une seule lettre : I, V ou X seulement, pour ne pas lire « Le », « Ce », « Me »)
    t = re.sub(r"\b((?:[IVXLCDM]{2,})|[IVX])(er|re|ère|ème|e)\b", ordo, t)

    # Années et nombres à quatre chiffres : « 1802 » -> « mille huit cent deux »
    t = re.sub(r"(?<![\d,.   ]\d)(?<![\d,.])\b(\d{4})\b(?![,.]\d|\s\d{3}\b)",
               lambda m: _cardinal(int(m.group(1))), t)
    t = re.sub(r"\s+", " ", t).strip()
    # un point d'abréviation qui servait aussi de point final : on garde la fin de phrase
    if fin in ".!?…" and fin and t and t[-1] not in ".!?…":
        t += "."
    return t
