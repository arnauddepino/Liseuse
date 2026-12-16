"""Tests de la normalisation maison : python3 -m unittest test_normalise (dans server/audio)."""
import unittest

from normalise import normaliser

CAS = {
    "Voir le chap. IV et le chap. 12.": "Voir le chapitre quatre et le chapitre 12.",
    "Comme il est dit p. 45 et pp. 46 à 50.": "Comme il est dit page 45 et pages 46 à 50.",
    "Lire le vol. 2, t. III, éd. Gallimard.": "Lire le volume 2, tome trois, édition Gallimard.",
    "Cf. la fig. 3 et le tableau n° 7.": "Confère la figure 3 et le tableau numéro 7.",
    "Selon l'art. 1240 du Code civil, § 2.": "Selon l'article mille deux cent quarante du Code civil, paragraphe 2.",
    "Il cite ibid. et op. cit., puis id.": "Il cite ibidem et ouvrage cité, puis idem.",
    "Mlle Dupont et MM. Martin sont arrivés.": "Mademoiselle Dupont et Messieurs Martin sont arrivés.",
    "Me Durand, avocat, et Mgr Lefèvre.": "Maître Durand, avocat, et Monseigneur Lefèvre.",
    "Au IIIe siècle av. J.-C. puis au Ve siècle apr. J.-C.":
        "Au troisième siècle avant Jésus-Christ puis au cinquième siècle après Jésus-Christ.",
    "Né en 1802, mort en 1885 (env.).": "Né en mille huit cent deux, mort en mille huit cent quatre-vingt-cinq (environ).",
    "Acte I, scène 2, v. 120.": "Acte un, scène 2, vers 120.",
    "M. et Mme Durand habitent au 1er étage.": "Monsieur et Madame Durand habitent au 1er étage.",
}

# Déjà bien lus par la voix : la normalisation ne doit pas y toucher
INTACTS = [
    "Henri IV, Louis XVI et Pie XII.", "Le 2e, la 3e et le 21e.", "La 1re fois, le 1er mai.",
    "Il pèse 3 kg et mesure 1,80 m.", "Il habite 12 bd Saint-Germain, 75006 Paris.",
    "Il a 1 200 euros et 3,1415 de pi.", "Le Mans, Ce jour-là. Me voici.", "Des fruits, etc.",
]


class Normalisation(unittest.TestCase):
    def test_cas(self):
        for src, attendu in CAS.items():
            self.assertEqual(normaliser(src), attendu)

    def test_intacts(self):
        for src in INTACTS:
            self.assertEqual(normaliser(src), src)


    def test_liaisons_par_voix(self):
        # Hélène : les trois règles
        self.assertEqual(normaliser("Les héros sont fatigués.", "Hélène"), "Lé héros sont fatigués.")
        self.assertEqual(normaliser("Il mange des haricots verts.", "Hélène"), "Il mange dé haricots verts.")
        self.assertEqual(normaliser("Les onze joueurs sont prêts.", "Hélène"), "Lé onze joueurs sont prêts.")
        # en milieu de phrase, « les héros » est bien lu : pas de réécriture
        self.assertEqual(normaliser("Il regarde les héros du film.", "Hélène"), "Il regarde les héros du film.")
        # h muet : rien ne change (« héroïnes », « honneurs »)
        self.assertEqual(normaliser("Des héroïnes et des honneurs.", "Hélène"), "Des héroïnes et des honneurs.")
        # Jules : seulement « Les » + h aspiré en début de phrase
        self.assertEqual(normaliser("Les onze joueurs sont prêts.", "Jules"), "Les onze joueurs sont prêts.")
        self.assertEqual(normaliser("— Les hiboux hululent.", "Jules"), "— Lé hiboux hululent.")
        # voix qui lient juste (Lilou…) ou voix inconnue : texte inchangé, l'intonation reste intacte
        for t in ("Les héros sont fatigués.", "Il mange des haricots verts.", "Les onze joueurs sont prêts."):
            self.assertEqual(normaliser(t, "Lilou"), t)
            self.assertEqual(normaliser(t), t)

    def test_homographes(self):
        verbes = {
            "Les poules du couvent couvent leurs œufs.": "Les poules du couvent couve leurs œufs.",
            "Ces élèves excellent en latin.": "Ces élèves excelle en latin.",
            "Ils président la séance.": "Ils préside la séance.",
            "Les pays émergent.": "Les pays émerge.",
            "Ils ne président jamais.": "Ils ne préside jamais.",
            "Ils se parent de bijoux.": "Ils se pare de bijoux.",
        }
        for src, attendu in verbes.items():
            self.assertEqual(normaliser(src), attendu)
        for src in ("C'est un excellent signe.", "Le président parle.", "Un orage violent éclata.",
                    "Les sœurs du couvent prient.", "Il est content.", "Il agit en président.",
                    "Un repas excellent pour la santé.", "Le président du couvent les reçoit."):
            self.assertEqual(normaliser(src), src)


if __name__ == "__main__":
    unittest.main()
