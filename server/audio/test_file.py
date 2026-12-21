"""Tests de la file d'attente du générateur : python3 -m unittest test_file (dans server/audio)."""
import json
import tempfile
import unittest
from pathlib import Path

import worker


class FileAttente(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        worker.AUDIO_DIR = Path(self.tmp.name)

    def demande(self, voix, cree, livre="a" * 16, **statut):
        d = worker.AUDIO_DIR / livre / voix
        d.mkdir(parents=True)
        (d / "job.json").write_text(json.dumps({"createdAt": cree, "sections": []}))
        if statut:
            (d / "status.json").write_text(json.dumps({"jobCreatedAt": cree, **statut}))

    def ordre(self):
        return [d.name for d, _ in worker.pending_jobs()]

    def test_ordre_des_demandes(self):
        self.demande("ninon", 1)
        self.demande("helene", 2)
        self.demande("coralie", 3)
        self.assertEqual(self.ordre(), ["ninon", "helene", "coralie"])

    def test_redemarrage_reprend_la_voix_en_cours(self):
        self.demande("coralie", 1)
        self.demande("lilou", 2, state="running")
        self.demande("jules", 0, state="done")
        self.assertEqual(self.ordre(), ["lilou", "coralie"])

    def test_relance_apres_erreur_reprend_son_tour(self):
        self.demande("helene", 1, state="queued", queuedAt=9)
        self.demande("lilou", 5)
        self.assertEqual(self.ordre(), ["lilou", "helene"])


if __name__ == "__main__":
    unittest.main()
