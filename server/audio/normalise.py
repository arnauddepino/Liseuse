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


# --------------------------------------------------------------------------- liaisons
# Phonon fait seul les liaisons obligatoires (« quand un », « ils ont », « dix ans ») : les
# réécrire casse l'intonation. Il se trompe seulement sur les exceptions (h aspiré, « onze »),
# et cela dépend de la voix (testé à l'oreille, déc. 2026). Chez une voix qui lie déjà juste,
# « lé » et « dé » dégradent l'intonation : chaque règle n'est active que pour les voix fautives.

# Mots à h aspiré courants (pas de liaison devant : « les / héros »). Formes listées en entier,
# car un préfixe attraperait des mots à h muet (« héroïne », « honneur », « horloge »).
H_ASPIRE = """
hache haches hachis hachoir haie haies haillon haillons haine haines haineux haineuse hall halls
halle halles halo halos halte haltes hamac hamacs hamburger hamburgers hameau hameaux hamster
hamsters hanche hanches handball handicap handicaps hangar hangars hanneton hannetons harangue
harangues hardi hardis hardie hardies hareng harengs haricot haricots harnais harpe harpes
harpon harpons hasard hasards hâte hausse hausses haut hauts haute hautes hautbois hauteur
hauteurs havre havres hennissement hennissements hérisson hérissons hernie hernies héron hérons
héros herse herses hêtre hêtres heurt heurts hibou hiboux hideux hideuse hideuses hippie hippies
hobby hobbies hockey homard homards honte hontes honteux honteuse honteuses hoquet hoquets
horde hordes hors hotte hottes houblon houblons houle houles housse housses houx hublot hublots
huche huches huguenot huguenots huit huitième huitièmes hurlement hurlements hutte huttes
hollandais hollandaise hollandaises hongrois hongroise hongroises
""".split()
_H = "|".join(sorted(H_ASPIRE, key=len, reverse=True))

# Règles, chacune avec la réécriture validée à l'écoute
LIAISONS = {
    # « Les héros » en début de phrase -> « Lé héros » (en milieu de phrase, la voix s'en sort)
    "les-h-debut": (rf"^([\s«“\"'(—–-]*)Les\s+(?=(?:{_H})\b)", r"\1Lé "),
    # « des haricots » -> « dé haricots »
    "des-h": (rf"\b([Dd])es\s+(?=(?:{_H})\b)", r"\1é "),
    # « les onze » -> « lé onze »
    "les-onze": (r"\b([Ll])es\s+(?=onzes?\b|onzièmes?\b)", r"\1é "),
}

# Règles actives par voix, d'après les tests (les autres voix lient correctement d'elles-mêmes)
VOIX_LIAISONS: dict[str, set[str]] = {
    "Hélène": {"les-h-debut", "des-h", "les-onze"},
    "Jules": {"les-h-debut"},
    "Tiphaine": {"les-onze"},
    "Ninon": {"les-onze"},
    "Orianne": {"les-onze"},
}


def liaisons(t: str, voix: str | None) -> str:
    for nom in sorted(VOIX_LIAISONS.get(voix or "", ())):
        motif, rempl = LIAISONS[nom]
        t = re.sub(motif, rempl, t, flags=0 if nom == "les-h-debut" else re.I)
    return t


# --------------------------------------------------------------------------- homographes
# Mots en -ent qui sont aussi un verbe au pluriel : « le couvent » / « elles couvent ». Phonon lit
# toujours la forme en « -an » ; un analyseur grammatical (spaCy, même le grand modèle) se trompe
# sur ces verbes rares. Des règles de grammaire suffisent : quand c'est le verbe, on envoie
# « couve », « excelle »… qui se prononcent exactement comme le verbe.
HOMOGRAPHES_ENT = {
    "affluent", "coïncident", "confluent", "content", "convergent", "couvent", "divergent",
    "émergent", "équivalent", "évident", "excellent", "expédient", "ferment", "influent",
    "négligent", "parent", "président", "résident", "somnolent", "violent",
}
SUJETS = {"ils", "elles", "qui"}
CLITIQUES = {"se", "s'", "s’", "ne", "n'", "n’", "y"}
DET_PLURIEL = {"les", "des", "ces", "mes", "tes", "ses", "nos", "vos", "leurs", "plusieurs",
               "quelques", "certains", "certaines", "deux", "trois", "quatre", "tous", "toutes",
               "nombreux", "nombreuses", "autres"}
DETERMINANTS = DET_PLURIEL | {"le", "la", "l'", "l’", "un", "une", "du", "leur", "son", "sa",
                              "ce", "cet", "cette", "mon", "ma", "ton", "ta", "notre", "votre"}
# mots outils : jamais un nom juste avant le verbe
OUTILS = DETERMINANTS | SUJETS | CLITIQUES | {
    "il", "elle", "on", "je", "tu", "nous", "vous", "et", "ou", "mais", "donc", "or", "ni", "car",
    "de", "d'", "d’", "à", "au", "aux", "en", "dans", "par", "pour", "sur", "sous", "avec", "sans",
    "très", "plus", "moins", "si", "aussi", "bien", "mal", "trop", "est", "sont", "était", "c'est",
    "que", "qu'", "dont", "où", "pas", "point", "comme", "tout", "toute", "fort", "assez", "peu",
}
_MOT = re.compile(r"[\wÀ-ÖØ-öø-ÿœŒæÆ]+['’]?|[^\s\w]")


def _est_verbe(toks: list[str], i: int) -> bool:
    avant = toks[i - 1].lower() if i > 0 else ""
    apres = toks[i + 1].lower() if i + 1 < len(toks) else ""
    if avant in SUJETS or avant in CLITIQUES:
        return True
    # « ils les président » : « les » + forme sans s ne peut pas être un déterminant + nom
    if avant == "les":
        return True
    if not avant or avant in OUTILS or not avant[0].isalpha():
        return False
    # nom pluriel juste avant (un adjectif s'accorderait : « élèves excellents »)
    if avant[-1] in "sxz":
        for k in range(i - 2, max(-1, i - 4), -1):
            w = toks[k].lower()
            if w in DET_PLURIEL:
                return True
            if w in DETERMINANTS or not w[0].isalpha():
                break
    # nom + mot + déterminant : « du couvent couvent leurs œufs »
    return apres in DETERMINANTS


def homographes(t: str) -> str:
    toks = _MOT.findall(t)
    if not any(w.lower() in HOMOGRAPHES_ENT for w in toks):
        return t
    out, pos = [], 0
    for i, w in enumerate(toks):
        j = t.index(w, pos)
        out.append(t[pos:j])
        out.append(w[:-2] if w.lower() in HOMOGRAPHES_ENT and _est_verbe(toks, i) else w)
        pos = j + len(w)
    out.append(t[pos:])
    return "".join(out)


def normaliser(t: str, voix: str | None = None) -> str:
    fin = t.rstrip()[-1:] if t.strip() else ""
    t = homographes(t)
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
    t = liaisons(t, voix)
    t = re.sub(r"\s+", " ", t).strip()
    # un point d'abréviation qui servait aussi de point final : on garde la fin de phrase
    if fin in ".!?…" and fin and t and t[-1] not in ".!?…":
        t += "."
    return t
