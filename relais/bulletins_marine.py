#!/usr/bin/env python3
"""Relais des bulletins marine côte de Météo-France pour la PWA « Météo croisée ».

Récupère, pour les 9 zones côtières de métropole :
  - le bulletin côte du jour (BMR),
  - le bulletin côte à 7 jours, réduit à la nuit et aux 3 jours suivants,
  - les avis de vent fort en cours (BMS côte),
puis écrit bulletins.json, que l'appli lit.

Source : l'interface interne qu'utilise meteofrance.com (ce n'est pas une API publique
documentée : elle peut changer sans préavis). Uniquement la bibliothèque standard.
Usage : python3 bulletins_marine.py [fichier_sortie]   (défaut : ../bulletins.json)
"""
import codecs
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

UA = "Mozilla/5.0 (meteo-croisee relais bulletins)"
API = "https://rwg.meteofrance.com/internet2018client/2.0/report"
ZONES = {
    "01-01": ("Frontière belge / Baie de Somme", "frontiere-belge-baie-de-somme"),
    "01-02": ("Baie de Somme / Cap de la Hague", "baie-de-somme-cap-de-la-hague"),
    "01-03": ("Cap de la Hague / Penmarc'h", "cap-de-la-hague-penmarc-h"),
    "01-04": ("Penmarc'h / Anse de l'Aiguillon", "penmarc-h-anse-de-l-aiguillon"),
    "01-05": ("Anse de l'Aiguillon / Frontière espagnole", "anse-de-l-aiguillon-frontiere-espagnole"),
    "02-01": ("Frontière espagnole / Port-Camargue", "frontiere-espagnole-port-camargue"),
    "02-02": ("Port-Camargue / Saint-Raphaël", "port-camargue-saint-raphael"),
    "02-03": ("Saint-Raphaël / Menton", "saint-raphael-menton"),
    "02-04": ("Corse", "corse-corse"),
}


def http(url, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status, r.headers, r.read()


def get_token():
    """Jeton de session : cookie mfsession posé par meteofrance.com, encodé en ROT13."""
    _, headers, _ = http("https://meteofrance.com/meteo-marine")
    for c in headers.get_all("Set-Cookie") or []:
        if c.startswith("mfsession="):
            return codecs.encode(urllib.parse.unquote(c.split(";", 1)[0].split("=", 1)[1]), "rot13")
    raise RuntimeError("cookie mfsession introuvable")


def report(token, domain, subtype, fmt):
    q = urllib.parse.urlencode({"domain": domain, "report_type": "marine", "report_subtype": subtype, "format": fmt})
    status, _, body = http(f"{API}?{q}", {"Authorization": "Bearer " + token})
    if status == 204 or not body.strip():
        return None
    return body


def txt(e):
    return " ".join((e.text or "").split()) if e is not None else ""


def lines(e):
    return [l.strip() for l in (e.text or "").splitlines() if l.strip()] if e is not None else []


def simplify(root, max_days=None):
    """Bulletin XML → {title, header, units, special, foot, produced, sections:[{id, title, lines}]}.
    max_days : ne garde que la nuit (n0) et les échéances j1..jN (situation et observations toujours gardées)."""
    secs = []
    for ech in root.findall("echeance"):
        eid = ech.get("idEcheance", "")
        if max_days is not None and eid.startswith("j") and eid[1:].isdigit() and int(eid[1:]) > max_days:
            continue
        ls = []
        for reg in ech.findall("region"):
            for el in reg:
                ls += lines(el)
        if not ls:
            continue
        secs.append({"id": eid, "title": txt(ech.find("titreEcheance")), "lines": ls})
    return {
        "title": txt(root.find("titreBulletin")),
        "header": lines(root.find("chapeauBulletin")),
        "units": lines(root.find("uniteBulletin")),
        "special": txt(root.find("bulletinSpecial")),
        "foot": txt(root.find("piedBulletin")),
        "produced": root.get("dateDeProduction"),
        "sections": secs,
    }


def bms_for_zone(bms, zone_id):
    """Ne garde que les blocs du BMS qui concernent la zone (ou l'en-tête commun)."""
    if not bms:
        return None
    dom = "BMSCOTE-" + zone_id
    blocs = [b for b in bms.get("text_bloc_item", []) if dom in (b.get("domain_id") or [])]
    if not any(b.get("bloc_title") for b in blocs):
        return None  # seul l'en-tête commun : pas d'avis sur cette zone
    return {
        "title": bms.get("report_title"),
        "update_time": bms.get("update_time"),
        "end_validity_time": bms.get("end_validity_time"),
        "blocs": [{
            "title": b.get("bloc_title") or "",
            "begin": b.get("begin_time") or "",
            "end": b.get("end_time") or "",
            "lines": [t.get("title") or t.get("text") or "" for t in b.get("text_items", [])],
        } for b in blocs],
    }


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bulletins.json")
    raw_dir = os.environ.get("RAW_DIR")  # facultatif : garder les réponses brutes pour déboguer
    token = get_token()
    errors = []

    def save_raw(name, body):
        if raw_dir and body:
            os.makedirs(raw_dir, exist_ok=True)
            with open(os.path.join(raw_dir, name), "wb") as f:
                f.write(body)

    bms = {}
    for basin in ("01", "02"):
        try:
            body = report(token, "BMSCOTE-" + basin, "BMS_cote_fr", "json")
            save_raw(f"BMS-{basin}.json", body)
            bms[basin] = json.loads(body) if body else None
        except Exception as ex:  # noqa: BLE001
            errors.append(f"BMS {basin}: {ex}")
            bms[basin] = None

    zones = {}
    for zid, (name, slug) in ZONES.items():
        z = {"name": name, "url": f"https://meteofrance.com/meteo-marine/{slug}/BMSCOTE-{zid}",
             "bms": bms_for_zone(bms.get(zid[:2]), zid)}
        for key, sub, days in (("bmr", "BMR_cote_fr", None), ("bmr7j", "BMR_cote7j_fr", 3)):
            try:
                body = report(token, "BMRCOTE-" + zid, sub, "xml")
                save_raw(f"{key}-{zid}.xml", body)
                z[key] = simplify(ET.fromstring(body), days) if body else None
            except Exception as ex:  # noqa: BLE001
                errors.append(f"{key} {zid}: {ex}")
                z[key] = None
            time.sleep(0.3)  # rester discret
        zones[zid] = z

    data = {"updated": int(time.time()), "source": "Météo-France (meteofrance.com)", "zones": zones, "errors": errors}
    ok = sum(1 for z in zones.values() if z.get("bmr"))
    if ok == 0:
        print("Aucun bulletin récupéré, fichier non modifié :", errors, file=sys.stderr)
        sys.exit(1)
    try:  # ne réécrit pas le fichier si les bulletins n'ont pas changé (évite un commit par heure)
        with open(out, encoding="utf-8") as f:
            if json.load(f).get("zones") == zones:
                print(f"{ok}/9 bulletins côte, inchangés")
                return
    except (OSError, ValueError):
        pass
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{ok}/9 bulletins côte, {sum(1 for z in zones.values() if z.get('bms'))} zone(s) sous avis BMS → {out}")
    if errors:
        print("Erreurs :", errors, file=sys.stderr)


if __name__ == "__main__":
    main()
