"""
Générateur audio de Lirr (voix Phonon de Gradium, entièrement local, sur le processeur).

Surveille data/audio/<livre>/<voix>/job.json (écrit par le serveur de synchro quand l'appli
demande l'audio d'un livre), puis génère chapitre par chapitre :
  NNN.m4a   l'audio du chapitre (AAC, lisible partout, iPad compris)
  NNN.json  le minutage de chaque phrase : {"units": [{"c": cfi, "s": début, "e": fin}, ...]}
et tient à jour status.json pour l'appli. Un arrêt en cours de route ne perd rien : au
redémarrage, les chapitres déjà prêts sont conservés.

Variables d'environnement :
  DATA_DIR     dossier des données partagé avec le serveur de synchro (défaut /data)
  MODEL_DIR    dossier du modèle Phonon (défaut /models/phonon-40m-fr)
  HF_TOKEN     jeton Hugging Face, nécessaire une seule fois pour télécharger le modèle
  THREADS      cœurs utilisés pour la génération (défaut 4)
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import traceback
import urllib.request
from pathlib import Path

import numpy as np

DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
AUDIO_DIR = DATA_DIR / "audio"
PREVIEW_DIR = DATA_DIR / "previews"  # extraits pour choisir une voix : <voix>.m4a et <voix>.json
MODEL_DIR = Path(os.environ.get("MODEL_DIR", "/models/phonon-40m-fr"))
THREADS = int(os.environ.get("THREADS", "4"))
MODEL_REPO = "gradium/phonon-40m-fr"
MODEL_FILES = ["config.json", "tokenizer.json", "model.q8.gguf", "default-voice.safetensors",
               "generation_config.json", "processor_config.json", "tokenizer_config.json"]

# Identifiant (sans accent, utilisé dans les adresses) -> nom de la voix Phonon
VOICES = {
    "helene": "Hélène", "lilou": "Lilou", "tiphaine": "Tiphaine", "maelys": "Maëlys", "ninon": "Ninon",
    "lucien": "Lucien", "noemie": "Noémie", "coralie": "Coralie", "orianne": "Orianne", "jules": "Jules",
}

# Texte des extraits (modifier ce texte régénère les extraits au prochain démarrage)
PREVIEW_TEXT = [
    "Il était une fois, au bord d'un lac tranquille, une maison que personne n'osait approcher.",
    "« Tu entends ce bruit ? » demanda-t-elle à voix basse, tandis que la nuit tombait sur le village.",
]

GAP_SENTENCE = 0.30  # silence entre deux phrases (secondes)
GAP_PARAGRAPH = 0.65  # silence entre deux paragraphes
LEAD_IN = 0.40  # silence en début de chapitre


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def write_atomic(path: Path, data: str):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(data, encoding="utf-8")
    tmp.replace(path)


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


# --------------------------------------------------------------------------- modèle

def ensure_model():
    if all((MODEL_DIR / f).exists() for f in MODEL_FILES):
        return
    token = os.environ.get("HF_TOKEN", "").strip()
    if not token:
        log("Modèle Phonon absent et HF_TOKEN vide : ajoute HF_TOKEN=... dans server/.env puis relance.")
        while True:
            time.sleep(3600)
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    for f in MODEL_FILES:
        dest = MODEL_DIR / f
        if dest.exists():
            continue
        log(f"Téléchargement du modèle : {f}")
        req = urllib.request.Request(f"https://huggingface.co/{MODEL_REPO}/resolve/main/{f}",
                                     headers={"Authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r, open(f"{dest}.part", "wb") as out:
                while chunk := r.read(1 << 20):
                    out.write(chunk)
        except Exception as e:
            # Pas d'arrêt : Docker relancerait aussitôt et on interrogerait Hugging Face en boucle.
            # On attend 10 minutes (le temps de corriger le jeton), puis on réessaie.
            hint = " Jeton refusé : vérifie HF_TOKEN dans server/.env, puis docker compose up -d --force-recreate audio." if "401" in str(e) else ""
            log(f"Téléchargement impossible ({e}).{hint} Nouvel essai dans 10 minutes.")
            time.sleep(600)
            return ensure_model()
        os.replace(f"{dest}.part", dest)
    log("Modèle téléchargé : tu peux retirer HF_TOKEN de server/.env.")


def load_tts():
    import ptts
    ptts.set_num_threads(THREADS)
    return ptts.TTS(str(MODEL_DIR), lang="fr", quant="q8")


# --------------------------------------------------------------------------- texte

SPEAKABLE = re.compile(r"[\w\d]", re.UNICODE)


LONG_SENTENCE = 260  # au-delà, la phrase est synthétisée en plusieurs morceaux (moins de risque de boucle)


def speakable_pieces(t: str) -> list[str]:
    """Découpe une phrase très longue en morceaux de moins de LONG_SENTENCE caractères, aux
    points-virgules, deux-points, tirets d'incise puis virgules, sans jamais couper un mot."""
    if len(t) <= LONG_SENTENCE:
        return [t]
    for sep in (r"(?<=[;:])\s+", r"\s+(?=[–—] )", r"(?<=,)\s+"):
        parts = [p for p in re.split(sep, t) if p.strip()]
        if len(parts) > 1:
            out: list[str] = []
            cur = ""
            for p in parts:
                if cur and len(cur) + 1 + len(p) > LONG_SENTENCE:
                    out.append(cur)
                    cur = p
                else:
                    cur = f"{cur} {p}".strip()
            if cur:
                out.append(cur)
            if all(len(x) <= LONG_SENTENCE for x in out):
                return out
            return [y for x in out for y in speakable_pieces(x)] if len(out) > 1 else out
    return [t]


def clean_text(t: str) -> str:
    t = t.replace(" ", " ").replace(" ", " ")
    t = re.sub(r"[«»“”„]", "", t)  # les guillemets n'apportent rien à l'oral
    # figures de géométrie : « A' », « D′ » se lisent « A prime » (l'apostrophe seule égare la voix)
    t = re.sub(r"\b([A-Z])['’′](?=[\s,.;:)]|$)", r"\1 prime", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t


# --------------------------------------------------------------------------- génération

def encode_m4a(audio: np.ndarray, sr: int, dest: Path):
    tmp = dest.with_suffix(".tmp.m4a")
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "-",
         "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", str(tmp)],
        input=audio.astype(np.float32).tobytes(), check=True)
    tmp.replace(dest)


# Garde-fou : la voix produit le son au fil de l'eau et décide seule quand s'arrêter. Sur une phrase
# inhabituelle, elle peut ne jamais s'arrêter (une heure de calcul sur une seule phrase). Une phrase
# française dure environ 0,07 s par caractère : au-delà de MAX_SEC_PER_CHAR, on coupe et on réessaie
# avec un autre tirage ; si ça recommence, la phrase est remplacée par un court silence.
MAX_SEC_PER_CHAR = 0.25
MAX_SEC_MIN = 8.0


def synth_bounded(tts, voice_name: str, text: str, sr: int, where: str) -> np.ndarray:
    limit = MAX_SEC_MIN + MAX_SEC_PER_CHAR * len(text)
    for attempt, seed in enumerate((None, 1234567, 7654321)):
        chunks: list[np.ndarray] = []
        n = 0
        overflow = False
        kw = {"voice": voice_name} if seed is None else {"voice": voice_name, "seed": seed}
        with tts.stream(text, **kw) as stream:
            for chunk in stream:
                c = np.asarray(chunk, dtype=np.float32).reshape(-1)
                chunks.append(c)
                n += len(c)
                if n / sr > limit:
                    overflow = True
                    break
        if not overflow:
            return np.concatenate(chunks) if chunks else np.zeros(0, np.float32)
        log(f"    {where} : la voix ne s'arrête pas (> {limit:.0f} s pour {len(text)} caractères)" + (", nouvel essai" if attempt < 2 else ""))
    log(f"    {where} : abandonnée, remplacée par un silence : « {text[:80]} »")
    return np.zeros(int(0.5 * sr), np.float32)


def generate_section(tts, voice_name: str, section: dict, dest_dir: Path) -> float:
    sr = tts.sample_rate
    parts: list[np.ndarray] = [np.zeros(int(LEAD_IN * sr), np.float32)]
    t = LEAD_IN
    timings = []
    for k, u in enumerate(section["units"]):
        text = clean_text(u["t"])
        if k > 0:
            gap = GAP_PARAGRAPH if u.get("p") else GAP_SENTENCE
            parts.append(np.zeros(int(gap * sr), np.float32))
            t += gap
        if not SPEAKABLE.search(text):
            timings.append({"c": u["c"], "s": round(t, 3), "e": round(t, 3)})
            continue
        pieces = [synth_bounded(tts, voice_name, p, sr, f"chapitre {section['index']}, phrase {k + 1}")
                  for p in speakable_pieces(text)]
        wav = np.concatenate(pieces) if len(pieces) > 1 else pieces[0]
        d = len(wav) / sr
        timings.append({"c": u["c"], "s": round(t, 3), "e": round(t + d, 3)})
        parts.append(wav)
        t += d
        if (k + 1) % 50 == 0:
            log(f"    chapitre {section['index']} : {k + 1}/{len(section['units'])} phrases")
    parts.append(np.zeros(int(0.5 * sr), np.float32))
    audio = np.concatenate(parts)
    peak = float(np.max(np.abs(audio))) if len(audio) else 0
    if peak > 0.99:
        audio = audio * (0.99 / peak)
    n = f"{section['index']:03d}"
    encode_m4a(audio, sr, dest_dir / f"{n}.m4a")
    write_atomic(dest_dir / f"{n}.json", json.dumps({"units": timings}, ensure_ascii=False))
    return len(audio) / sr


def ensure_previews(tts):
    """Deux phrases par voix, générées une fois : l'appli les fait écouter avant de choisir."""
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    for vid, name in VOICES.items():
        meta = read_json(PREVIEW_DIR / f"{vid}.json")
        if meta and meta.get("text") == PREVIEW_TEXT and (PREVIEW_DIR / f"{vid}.m4a").exists():
            continue
        try:
            sr = tts.sample_rate
            parts = [np.zeros(int(0.15 * sr), np.float32)]
            for k, text in enumerate(PREVIEW_TEXT):
                if k:
                    parts.append(np.zeros(int(GAP_SENTENCE * sr), np.float32))
                parts.append(np.asarray(tts.synth(clean_text(text), voice=name), dtype=np.float32).reshape(-1))
            parts.append(np.zeros(int(0.3 * sr), np.float32))
            audio = np.concatenate(parts)
            peak = float(np.max(np.abs(audio))) if len(audio) else 0
            if peak > 0.99:
                audio = audio * (0.99 / peak)
            encode_m4a(audio, sr, PREVIEW_DIR / f"{vid}.m4a")
            write_atomic(PREVIEW_DIR / f"{vid}.json", json.dumps({"text": PREVIEW_TEXT}, ensure_ascii=False))
            log(f"Extrait prêt : {name}")
        except Exception:
            # un extrait raté ne doit pas empêcher la génération des livres
            traceback.print_exc()


def pending_jobs():
    for job_path in sorted(AUDIO_DIR.glob("*/*/job.json")):
        voice_dir = job_path.parent
        if voice_dir.name not in VOICES:
            continue
        job = read_json(job_path)
        if not job:
            continue
        st = read_json(voice_dir / "status.json")
        # terminé, ou en erreur (on ne réessaie qu'à la prochaine demande de l'appli)
        if st and st.get("jobCreatedAt") == job["createdAt"] and st.get("state") in ("done", "error"):
            continue
        yield voice_dir, job


def run_job(tts, voice_dir: Path, job: dict):
    voice_name = VOICES[voice_dir.name]
    st = read_json(voice_dir / "status.json")
    if not st or st.get("jobCreatedAt") != job["createdAt"]:
        # nouvelle demande : on repart de zéro pour ce livre et cette voix
        for f in voice_dir.glob("[0-9][0-9][0-9].*"):
            f.unlink()
        st = {"jobCreatedAt": job["createdAt"], "voice": voice_dir.name, "sections": []}
    sections = {s["index"]: s for s in job["sections"]}
    ready = {s["index"]: s["duration"] for s in st["sections"]
             if (voice_dir / f"{s['index']:03d}.m4a").exists()}

    def save(state: str, error: str | None = None):
        st.update(state=state, total=len(sections), done=len(ready), error=error, updatedAt=int(time.time() * 1000),
                  sections=[{"index": i, "duration": round(d, 2)} for i, d in sorted(ready.items())])
        write_atomic(voice_dir / "status.json", json.dumps(st, ensure_ascii=False))

    log(f"Livre {voice_dir.parent.name}, voix {voice_name} : {len(ready)}/{len(sections)} chapitres déjà prêts")
    save("running")
    order = sorted(sections)
    while len(ready) < len(sections):
        # le chapitre en cours de lecture passe en premier, puis la suite, puis le début du livre
        start = int((read_json(voice_dir / "priority.json") or {}).get("start", 0))
        todo = [i for i in order if i not in ready]
        after = [i for i in todo if i >= start]
        idx = (after or todo)[0]
        t0 = time.time()
        d = generate_section(tts, voice_name, sections[idx], voice_dir)
        ready[idx] = d
        log(f"  chapitre {idx} : {d / 60:.1f} min d'audio en {time.time() - t0:.0f} s")
        save("running")
        # une nouvelle demande est arrivée entre-temps : on l'abandonne au profit de la nouvelle
        cur = read_json(voice_dir / "job.json")
        if not cur or cur.get("createdAt") != job["createdAt"]:
            return
    save("done")
    log(f"Livre {voice_dir.parent.name}, voix {voice_name} : terminé")


def main():
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    ensure_model()
    tts = load_tts()
    log(f"Générateur audio prêt (Phonon, {THREADS} cœurs)")
    ensure_previews(tts)
    while True:
        busy = False
        for voice_dir, job in pending_jobs():
            busy = True
            try:
                run_job(tts, voice_dir, job)
            except Exception as e:
                if not voice_dir.exists():
                    # livre supprimé pendant la génération : rien à signaler, on passe au suivant
                    log(f"Livre {voice_dir.parent.name} supprimé pendant la génération : abandon")
                    continue
                traceback.print_exc()
                st = read_json(voice_dir / "status.json") or {"jobCreatedAt": job["createdAt"], "sections": []}
                st.update(state="error", error=str(e)[:300])
                write_atomic(voice_dir / "status.json", json.dumps(st, ensure_ascii=False))
            break  # on revérifie la liste après chaque livre (priorités, nouvelles demandes)
        if not busy:
            time.sleep(5)


if __name__ == "__main__":
    main()
