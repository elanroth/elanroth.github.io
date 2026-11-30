#!/usr/bin/env python3
"""Copy the Name 2000 Athletes roster into the site as a read-only snapshot.

Reads the local roster tool's players.json and writes public/athletes/data.json
with only what the public page needs (confirmed names, sport, team). Run it
whenever the roster grows:

    python3 scripts/athletes-sync.py
    python3 scripts/athletes-sync.py /path/to/players.json
"""
import json
import sys
from datetime import date
from pathlib import Path

DEFAULT_SRC = Path.home() / "Desktop/Archive/Math/OG Work/2000 Athletes/server/data/players.json"
OUT = Path(__file__).resolve().parent.parent / "public/athletes/data.json"
GOAL = 2000
SPORTS = ["Basketball", "Soccer", "Baseball", "Football", "Hockey", "Tennis"]


def norm_sport(s: str) -> str:
    s = (s or "").strip()
    for canon in SPORTS:
        if s.lower() == canon.lower():
            return canon
    return s


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC
    players = json.loads(src.read_text())
    confirmed = [
        {"name": p["name"].strip(), "sport": norm_sport(p.get("sport", "")), "team": (p.get("team") or "").strip()}
        for p in players
        if p.get("status") == "confirmed" and p.get("name", "").strip()
    ]
    out = {
        "goal": GOAL,
        "entered": len(players),
        "updated": date.today().isoformat(),
        "players": confirmed,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"{len(confirmed)} confirmed of {len(players)} entered -> {OUT.relative_to(OUT.parents[2])}")


if __name__ == "__main__":
    main()
